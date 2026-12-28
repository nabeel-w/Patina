// Files that Bun bundles into a compiled Patina as text, imported with `with { type: "text" }`, so that the desktop
// app's core, which is one program with no source folder, still has them.
declare module "*.md" {
  const text: string;
  export default text;
}
declare module "*.cs" {
  const text: string;
  export default text;
}
