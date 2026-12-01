/** The build inlines stylesheets as text through esbuild's `text` loader. */
declare module '*.css' {
  const text: string
  export default text
}
