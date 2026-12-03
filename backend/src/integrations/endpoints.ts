/** Provider base URLs. Not env-configurable (ARCHITECTURE §18.2); tests inject fake local servers. */
export interface IntegrationEndpoints {
  notion: {
    /** Origin of the Notion API, no trailing slash. */
    apiBase: string;
    authorizeUrl: string;
  };
  google: {
    authorizeUrl: string;
    tokenUrl: string;
    revokeUrl: string;
    /** Drive multipart upload endpoint, without query. */
    uploadUrl: string;
  };
}

export const DEFAULT_ENDPOINTS: IntegrationEndpoints = {
  notion: { apiBase: 'https://api.notion.com', authorizeUrl: 'https://api.notion.com/v1/oauth/authorize' },
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files',
  },
};

export type IntegrationEndpointOverrides = { [K in keyof IntegrationEndpoints]?: Partial<IntegrationEndpoints[K]> };

export function resolveEndpoints(overrides: IntegrationEndpointOverrides | undefined): IntegrationEndpoints {
  return {
    notion: { ...DEFAULT_ENDPOINTS.notion, ...overrides?.notion },
    google: { ...DEFAULT_ENDPOINTS.google, ...overrides?.google },
  };
}
