import js from "@eslint/js";
import babel from "@babel/eslint-parser";

export default [
  js.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parser: babel,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: { babelrc: false, configFile: false, parserOpts: { plugins: ["typescript"] } },
      },
    },
    rules: {
      // The type checker already reports unknown and unused names, and knows about types.
      "no-undef": "off",
      "no-unused-vars": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  // A .tsx file holds JSX as well.
  {
    files: ["**/*.tsx"],
    languageOptions: { parserOptions: { requireConfigFile: false, babelOptions: { babelrc: false, configFile: false, parserOpts: { plugins: ["typescript", "jsx"] } } } },
  },
  // These patterns match control and combining characters on purpose.
  { files: ["server/ai/moderation.ts"], rules: { "no-control-regex": "off", "no-misleading-character-class": "off" } },
];
