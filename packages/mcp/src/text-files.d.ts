// Text files that are imported, so that they are inside Patina when it is one program.
declare module "*.md" {
  const text: string;
  export default text;
}

declare module "*.cs" {
  const text: string;
  export default text;
}
