/** The color a language is known by, so an open file can be told apart at a glance. */
const TINTS: ReadonlyArray<readonly [extensions: string, color: string]> = [
  ["ts tsx mts cts", "light-dark(#2f74c0, #5aa2ee)"],
  ["js jsx mjs cjs", "light-dark(#b08800, #f0db4f)"],
  ["json jsonc yaml yml toml ini env", "light-dark(#7d6b45, #cbb27a)"],
  ["css scss sass less", "light-dark(#7a4fc4, #b18cf2)"],
  ["html htm vue svelte xml svg", "light-dark(#d1491f, #ff8a5c)"],
  ["md mdx txt", "light-dark(#4d6a80, #9fbcd2)"],
  ["py ipynb", "light-dark(#33698f, #ffd95a)"],
  ["rs", "light-dark(#a8532a, #ec9a6d)"],
  ["go", "light-dark(#0086a8, #4fd0ea)"],
  ["cs java kt kts", "light-dark(#7b3fa0, #cf92ee)"],
  ["c h cpp hpp cc", "light-dark(#3a5fa8, #86a9f2)"],
  ["lua luau", "light-dark(#2b3fb5, #8c9cff)"],
  ["rb php swift", "light-dark(#c0314a, #ff7f92)"],
  ["sh bash zsh ps1 bat cmd", "light-dark(#3b7d3e, #86d28a)"],
];

const TINT_BY_EXTENSION = new Map(
  TINTS.flatMap(([extensions, color]) =>
    extensions.split(" ").map((extension) => [extension, color] as const),
  ),
);

export const languageTint = (path: string): string | null =>
  TINT_BY_EXTENSION.get(path.slice(path.lastIndexOf(".") + 1).toLowerCase()) ?? null;
