/** The namespace of every feature's messages: `features.<name>.<key>`. Pure; shared by the registry and the page controls. */
export const FEATURES_NAMESPACE = "features";

/** The prefix of a feature's own message keys. */
export function featureMessagePrefix(name: string): string {
  return `${FEATURES_NAMESPACE}.${name}.`;
}
