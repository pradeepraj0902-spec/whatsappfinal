import { z } from "zod";
import type { AppConfig } from "../types.js";

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional()
});

const phoneDetailsSchema = z.object({
  id: z.string(),
  display_phone_number: z.string().optional(),
  verified_name: z.string().optional(),
  is_on_biz_app: z.boolean(),
  platform_type: z.string()
});

const phoneNumbersSchema = z.object({
  data: z.array(z.object({ id: z.string() }))
});

const acceptedSyncSchema = z.object({
  request_id: z.string().min(1)
});

const graphErrorSchema = z.object({
  error: z.object({
    code: z.number().optional(),
    message: z.string().optional()
  })
});

export class MetaApiError extends Error {
  constructor(
    readonly code: string,
    readonly httpStatus: number,
    readonly providerCode?: number
  ) {
    super(code);
    this.name = "MetaApiError";
  }
}

export interface CoexistenceAsset {
  accessToken: string;
  tokenExpiresAt: Date | null;
  providerAccountId: string;
  providerPhoneNumberId: string;
  phoneNumber: string | null;
  profileName: string | null;
}

export class MetaWhatsappService {
  constructor(private readonly config: AppConfig) {}

  async exchangeAndValidateCoexistence(
    code: string,
    messagingAccountId: string,
    phoneNumberId: string
  ): Promise<CoexistenceAsset> {
    if (!this.config.metaAppId || !this.config.metaAppSecret) {
      throw new MetaApiError("META_NOT_CONFIGURED", 503);
    }

    const tokenUrl = new URL(`https://graph.facebook.com/${this.config.metaGraphApiVersion}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", this.config.metaAppId);
    tokenUrl.searchParams.set("client_secret", this.config.metaAppSecret);
    tokenUrl.searchParams.set("code", code);
    const tokenPayload = await this.request(tokenUrl, undefined, { method: "GET" });
    const tokenResult = tokenResponseSchema.safeParse(tokenPayload);
    if (!tokenResult.success) throw new MetaApiError("META_INVALID_TOKEN_RESPONSE", 502);

    const accessToken = tokenResult.data.access_token;
    const phoneUrl = this.graphUrl(phoneNumberId);
    phoneUrl.searchParams.set("fields", "id,display_phone_number,verified_name,is_on_biz_app,platform_type");
    const phonePayload = await this.request(phoneUrl, accessToken, { method: "GET" });
    const phoneResult = phoneDetailsSchema.safeParse(phonePayload);
    if (
      !phoneResult.success ||
      phoneResult.data.id !== phoneNumberId ||
      phoneResult.data.is_on_biz_app !== true ||
      phoneResult.data.platform_type !== "CLOUD_API"
    ) {
      throw new MetaApiError("META_ACCOUNT_NOT_ELIGIBLE_FOR_COEXISTENCE", 422);
    }

    const numbersUrl = this.graphUrl(`${messagingAccountId}/phone_numbers`);
    numbersUrl.searchParams.set("fields", "id");
    const numbersPayload = await this.request(numbersUrl, accessToken, { method: "GET" });
    const numbersResult = phoneNumbersSchema.safeParse(numbersPayload);
    if (!numbersResult.success || !numbersResult.data.data.some((number) => number.id === phoneNumberId)) {
      throw new MetaApiError("META_ASSETS_DO_NOT_MATCH", 422);
    }

    await this.request(this.graphUrl(`${messagingAccountId}/subscribed_apps`), accessToken, {
      method: "POST"
    });

    return {
      accessToken,
      tokenExpiresAt: tokenResult.data.expires_in
        ? new Date(Date.now() + tokenResult.data.expires_in * 1000)
        : null,
      providerAccountId: messagingAccountId,
      providerPhoneNumberId: phoneNumberId,
      phoneNumber: phoneResult.data.display_phone_number ?? null,
      profileName: phoneResult.data.verified_name ?? null
    };
  }

  async requestHistorySync(
    accessToken: string,
    phoneNumberId: string,
    syncType: "smb_app_state_sync" | "history"
  ): Promise<string> {
    const response = await this.request(this.graphUrl(`${phoneNumberId}/smb_app_data`), accessToken, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", sync_type: syncType })
    });
    const parsed = acceptedSyncSchema.safeParse(response);
    if (!parsed.success) throw new MetaApiError("META_INVALID_SYNC_RESPONSE", 502);
    return parsed.data.request_id;
  }

  private graphUrl(path: string): URL {
    return new URL(`https://graph.facebook.com/${this.config.metaGraphApiVersion}/${path}`);
  }

  private async request(url: URL, accessToken: string | undefined, init: RequestInit): Promise<unknown> {
    const headers = new Headers(init.headers);
    if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
    let response: Response;
    try {
      response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(10_000) });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new MetaApiError("META_REQUEST_TIMEOUT", 504);
      }
      if (error instanceof TypeError) throw new MetaApiError("META_UNAVAILABLE", 502);
      throw error;
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new MetaApiError("META_INVALID_RESPONSE", 502);
    }

    const graphError = graphErrorSchema.safeParse(payload);
    if (!response.ok || graphError.success) {
      throw new MetaApiError(
        "META_REQUEST_REJECTED",
        response.status >= 400 && response.status < 600 ? response.status : 502,
        graphError.success ? graphError.data.error.code : undefined
      );
    }
    return payload;
  }
}
