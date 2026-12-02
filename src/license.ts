import { requestUrl } from "obsidian";
import { t } from "./i18n";

export interface LicensePayload {
  product: string;
  licenseId: string;
  userName: string;
  expiresAt: string;
  maxDevices?: number;
  features: string[];
  issuedAt?: string;
}

export interface LicenseVerifyResult {
  valid: boolean;
  reason?: string;
  payload?: LicensePayload;
  message?: string;
}

const WORKER_VERIFY_URL = "https://license.letschips.xyz/api/verify-device";

type CapturedSubtle = Pick<SubtleCrypto, "importKey" | "verify">;

// WebCrypto is taken once at load: replacing crypto.subtle later does not reach the license check.
const SUBTLE: CapturedSubtle | null = (() => {
  try {
    const subtle = (globalThis.crypto ?? (typeof window !== "undefined" ? window.crypto : undefined))?.subtle;
    return subtle ? Object.freeze({ importKey: subtle.importKey.bind(subtle), verify: subtle.verify.bind(subtle) }) : null;
  } catch {
    return null;
  }
})();

let subtleCheck: Promise<boolean> | null = null;

// A verifier that accepts an all-zero signature is not a real verifier; no license is trusted then.
function subtleTrusted(): Promise<boolean> {
  subtleCheck ??= (async () => {
    if (!SUBTLE) return false;
    try {
      const key = await importEd25519PublicKey(CRISP_PUBLIC_KEY_PEM);
      const accepted = await SUBTLE.verify("Ed25519", key, new Uint8Array(64), new TextEncoder().encode("crisp-annotations/self-test"));
      return accepted === false;
    } catch {
      return false;
    }
  })();
  return subtleCheck;
}

export const CRISP_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAiz41HIDpD59SH3DjKnovUO+EEhTJXjvmiug/ev9t4ZQ=
-----END PUBLIC KEY-----`;

export const CRISP_LICENSE_PRODUCTS = [
  "Crisp Suite",
  "Crisp Organize",
  "Crisp ASR",
  "Crisp Annotations",
  "Crisp File Explorer",
  "Crisp Focus",
  "Crisp Reading Rail",
  "Crisp Base",
] as const;


/**
 * Chat apps mangle long codes when they are copied: line breaks, spaces (incl. full-width/NBSP),
 * zero-width characters, and surrounding text such as "卡密：…。". Returns the bare code.
 */
export function normalizeLicenseCode(input: unknown): string {
  if (typeof input !== "string") return "";
  const compact = input.replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, "");
  const match = compact.match(/[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/);
  return match ? match[0] : compact;
}

export function base64UrlToUint8Array(base64url: string): Uint8Array {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const pad = base64.length % 4;
  const padded = pad ? base64 + "=".repeat(4 - pad) : base64;
  const raw = atob(padded);
  const buffer = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    buffer[i] = raw.charCodeAt(i);
  }
  return buffer;
}

export async function importEd25519PublicKey(pem: string): Promise<CryptoKey> {
  const pemContents = pem
    .replace("-----BEGIN PUBLIC KEY-----", "")
    .replace("-----END PUBLIC KEY-----", "")
    .replace(/\s/g, "");
  const der = base64UrlToUint8Array(pemContents);
  const derArrayBuffer = der.buffer.slice(der.byteOffset, der.byteOffset + der.byteLength) as ArrayBuffer;
  if (!SUBTLE) throw new Error(t("当前环境无法验证签名", "Signatures can't be verified in this environment"));
  return await SUBTLE.importKey(
    "spki",
    derArrayBuffer,
    { name: "Ed25519" },
    true,
    ["verify"]
  );
}

function getDeviceId(): string {
  const app = (window as unknown as { app?: { appId?: string; vault?: { getName(): string } } }).app;
  if (app?.appId) return app.appId;
  if (app?.vault?.getName) return `vault-${encodeURIComponent(app.vault.getName())}`;
  return "device-default";
}

/**
 * 本地 Ed25519 解密验签 + Obsidian requestUrl 在线设备数限制校验
 */
export async function verifyLicenseCode(
  licenseCode: string,
  targetPluginId: string = "crisp-annotations",
  skipOnline: boolean = false
): Promise<LicenseVerifyResult> {
  const trimmed = normalizeLicenseCode(licenseCode);
  if (!trimmed) {
    return { valid: false, reason: t("授权码为空", "The license key is empty") };
  }

  const parts = trimmed.split(".");
  if (parts.length !== 2) {
    return { valid: false, reason: t("授权码格式无效（必须包含 payload 与签名）", "Invalid license key format (it must contain a payload and a signature)") };
  }

  const [payloadBase64, signatureBase64] = parts;

  try {
    const payloadJson = new TextDecoder().decode(base64UrlToUint8Array(payloadBase64));
    const payload = JSON.parse(payloadJson) as LicensePayload;

    if (!(CRISP_LICENSE_PRODUCTS as readonly string[]).includes(payload.product)) {
      return { valid: false, reason: t("授权码不属于 Crisp 系列插件", "This license key is not for Crisp plugins") };
    }

    const features = Array.isArray(payload.features) ? payload.features : [];
    const hasFeaturePermission = features.includes("all") || features.includes(targetPluginId);
    if (!hasFeaturePermission) {
      return { valid: false, reason: t(`该授权码未包含 ${targetPluginId} 权限`, `This license key doesn't include ${targetPluginId}`) };
    }

    if (payload.expiresAt) {
      const expireTime = new Date(payload.expiresAt).getTime();
      if (Number.isFinite(expireTime) && Date.now() > expireTime) {
        const formattedDate = payload.expiresAt.split("T")[0];
        return { valid: false, reason: t(`授权已于 ${formattedDate} 到期`, `The license expired on ${formattedDate}`) };
      }
    }

    const signature = base64UrlToUint8Array(signatureBase64);
    const signatureArrayBuffer = signature.buffer.slice(signature.byteOffset, signature.byteOffset + signature.byteLength) as ArrayBuffer;
    const dataBytes = new TextEncoder().encode(payloadBase64);
    const dataArrayBuffer = dataBytes.buffer.slice(dataBytes.byteOffset, dataBytes.byteOffset + dataBytes.byteLength) as ArrayBuffer;

    if (!SUBTLE || !(await subtleTrusted())) {
      return { valid: false, reason: t("当前环境无法验证签名", "Signatures can't be verified in this environment") };
    }
    const publicKey = await importEd25519PublicKey(CRISP_PUBLIC_KEY_PEM);
    const isSignatureValid = await SUBTLE.verify(
      "Ed25519",
      publicKey,
      signatureArrayBuffer,
      dataArrayBuffer
    );

    if (isSignatureValid !== true) {
      return { valid: false, reason: t("授权签名无效或伪造", "The license signature is invalid or forged") };
    }

    if (skipOnline) {
      return { valid: true, payload };
    }

    try {
      const deviceId = getDeviceId();
      const res = await Promise.race([
        requestUrl({
          url: WORKER_VERIFY_URL,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            licenseCode: trimmed,
            deviceId: deviceId,
            action: "activate",
            pluginId: targetPluginId
          }),
          throw: false
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Crisp license check timeout")), 2500)
        )
      ]);

      let cloudResult: { valid?: boolean; reason?: string; reasonEn?: string; message?: string; messageEn?: string; errorType?: string } | null = null;
      try {
        cloudResult = res.json as { valid?: boolean; reason?: string; reasonEn?: string; message?: string; messageEn?: string; errorType?: string };
      } catch {
        cloudResult = null;
      }

      // 1. 明确的服务端业务拒绝（200/400/401/403 且带有明确的 valid: false）
      const isAuthDenial =
        (res.status === 200 || res.status === 400 || res.status === 401 || res.status === 403) &&
        cloudResult !== null &&
        cloudResult.valid === false;

      if (isAuthDenial) {
        return {
          valid: false,
          reason: t(cloudResult?.reason ?? "", cloudResult?.reasonEn ?? cloudResult?.reason ?? "") || t("授权已被服务端拒绝或设备数已达上限", "The license was rejected by the server, or the device limit has been reached")
        };
      }

      // 2. 服务端明确批准（200 OK 且 valid: true）
      if (res.status === 200 && cloudResult && cloudResult.valid === true) {
        return {
          valid: true,
          payload,
          message: (t(cloudResult.message ?? "", cloudResult.messageEn ?? cloudResult.message ?? "") || cloudResult.message)
        };
      }

      // 3. 服务端异常或不可达时，记录警告并宽容放行
      console.warn(`[Crisp Annotations] 授权服务器返回异常状态码: ${res.status}，临时以本地有效签名离线放行`);
    } catch (netErr) {
      console.debug("Crisp Annotations license online check offline fallback", netErr);
    }

    return { valid: true, payload };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { valid: false, reason: t(`解析授权码失败: ${msg}`, `Failed to parse the license key: ${msg}`) };
  }
}

// Paid Crisp plugins that may already hold a suite code in this vault. Module constant on purpose.
const CRISP_SIBLING_PLUGIN_IDS = [
  "crisp-annotations", "crisp-asr", "crisp-base", "crisp-file-explorer", "crisp-focus",
  "crisp-mind", "crisp-pets", "crisp-pulse", "crisp-reading-rail", "crisp-recall",
  "crisp-ripple", "crisp-search", "crisp-tempo", "crisp-visual",
] as const;

interface SiblingScanApp {
  vault?: {
    configDir?: string;
    adapter?: {
      exists(path: string): Promise<boolean>;
      read(path: string): Promise<string>;
    };
  };
  plugins?: { plugins?: Record<string, { settings?: Record<string, unknown>; options?: Record<string, unknown>; licenseKey?: unknown } | undefined> };
}

/**
 * Codes saved by sibling Crisp plugins in this vault that pass the local signature check
 * (read-only; nothing is written). The caller must still verify each one online before using it.
 */
export async function discoverVaultCrispLicenses(
  app: unknown,
  targetPluginId: string = "crisp-annotations",
  limit: number = 5,
): Promise<string[]> {
  const host = app as SiblingScanApp | null | undefined;
  if (!host) return [];
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (code: unknown): void => {
    const normalized = normalizeLicenseCode(code);
    if (!normalized.includes(".") || seen.has(normalized)) return;
    seen.add(normalized);
    candidates.push(normalized);
  };
  for (const id of CRISP_SIBLING_PLUGIN_IDS) {
    if (id === targetPluginId) continue;
    const sibling = host.plugins?.plugins?.[id];
    add(sibling?.settings?.licenseCode);
    add(sibling?.settings?.licenseKey);
    add(sibling?.options?.licenseCode);
    add(sibling?.licenseKey);
  }
  const adapter = host.vault?.adapter;
  const configDir = host.vault?.configDir;
  if (adapter && configDir) {
    for (const id of CRISP_SIBLING_PLUGIN_IDS) {
      if (id === targetPluginId) continue;
      try {
        const path = `${configDir}/plugins/${id}/data.json`;
        if (!(await adapter.exists(path))) continue;
        const data = JSON.parse(await adapter.read(path)) as Record<string, unknown> | null;
        add(data?.licenseCode || data?.licenseKey || data?.license);
        // Crisp Pulse keeps its settings nested under `settings`.
        const nested = data?.settings as Record<string, unknown> | undefined;
        add(nested?.licenseCode || nested?.licenseKey);
      } catch {
        // A missing or unreadable sibling file is simply skipped.
      }
    }
  }
  const valid: string[] = [];
  for (const code of candidates) {
    if (valid.length >= limit) break;
    if ((await verifyLicenseCode(code, targetPluginId, true)).valid) valid.push(code);
  }
  return valid;
}

/**
 * Tries sibling codes one by one; the first that passes the online check is handed to `accept`
 * (which saves it and applies it through the plugin's own gate). Stops as soon as the plugin's own
 * code changed or the plugin was unloaded. Returns true when a code was accepted.
 */
export async function inheritSiblingLicense(
  app: unknown,
  hooks: {
    targetPluginId?: string;
    currentCode(): string;
    aborted(): boolean;
    accept(code: string, result: LicenseVerifyResult): Promise<void>;
  },
): Promise<boolean> {
  const target = hooks.targetPluginId ?? "crisp-annotations";
  const startCode = hooks.currentCode();
  const candidates = (await discoverVaultCrispLicenses(app, target)).filter((candidate) => candidate !== startCode);
  for (const candidate of candidates) {
    if (hooks.aborted() || hooks.currentCode() !== startCode) return false;
    const result = await verifyLicenseCode(candidate, target);
    if (hooks.aborted() || hooks.currentCode() !== startCode) return false;
    if (!result.valid) continue;
    await hooks.accept(candidate, result);
    return true;
  }
  return false;
}
