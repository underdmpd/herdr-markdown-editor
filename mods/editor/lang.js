// File name -> the language token for Herdr's code editor.
//
// Herdr highlights with syntect's default syntax set (the Sublime Text grammars), which
// looks a token up by file extension first, then by name. So the extension itself is the
// right token for most files ("py", "rs", "go", "md", "json", "zshrc", ...). This table
// only covers languages the default set lacks, mapped to the closest one it has, as Herdr's
// own Files panel does: TypeScript has no grammar there, and JavaScript's colours it well.

const CLOSEST = {
  ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js",
  jsonc: "json", json5: "json", toml: "yaml", svelte: "html", vue: "html", astro: "html",
  scss: "css", less: "css", sass: "css", mdx: "md", zsh: "sh", fish: "sh",
  kt: "java", kts: "java", gradle: "groovy",
};

export function language(file) {
  const name = file.split("/").pop();
  const lower = name.toLowerCase();
  if (lower === "makefile" || lower === "gnumakefile") return "Makefile";
  if (lower === "dockerfile") return "sh";
  const ext = lower.includes(".") ? lower.split(".").pop() : "";
  if (!ext) return "text";
  return CLOSEST[ext] ?? ext;
}
