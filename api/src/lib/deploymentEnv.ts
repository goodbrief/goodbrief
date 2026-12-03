/** Read deployment-specific values only when their feature is used. */
export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Missing deployment setting: " + name);
  return value;
}
