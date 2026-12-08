// Stand-in for @ai-sdk/gateway in the browser build, set in next.config.ts. It exports each name `ai` imports from the
// gateway. Remove with https://github.com/aduthekaddu/orbit/issues/480.
const unavailable = () => {
  throw new Error("The AI Gateway is not available in the browser");
};

export class GatewayError extends Error {
  static isInstance(_error: unknown): boolean {
    return false;
  }
}
export class GatewayAuthenticationError extends GatewayError {}
export const createGateway = unavailable;
export const gateway = unavailable;
