import type { App } from "@slack/bolt";

/** The Web API client Bolt hands to every listener. */
export type SlackClient = App["client"];

/**
 * The same client with every Web API call authorized as one workspace. In OAuth mode `app.client`
 * has no token, so background work has to go through this; Bolt already does it for listeners.
 */
export function clientWithToken(client: SlackClient, token: string): SlackClient {
  return new Proxy(client, {
    get(target, name) {
      const group = Reflect.get(target, name);
      // Only the method groups (chat, views, users...) are wrapped.
      if (typeof group !== "object" || group === null) return group;
      return new Proxy(group, {
        get(methods, methodName) {
          const method = Reflect.get(methods, methodName);
          if (typeof method !== "function") return method;
          return (args?: object) => method.call(methods, { ...args, token });
        },
      });
    },
  });
}
