import { readFileSync } from "node:fs";

const selectSource = readFileSync("src/shared/ui/AppSelect.tsx", "utf8");
const styleSource = readFileSync("src/styles/app.css", "utf8");

const requiredSnippets = [
  '@radix-ui/react-dismissable-layer',
  "DismissableLayerBranch",
  "<DismissableLayerBranch asChild>",
  "createPortal(",
  "document.body",
  "onPointerDown={(event) => {",
  "onClick={(event) => {",
  "handleMenuWheel",
  "onWheel={handleMenuWheel}",
  "chooseOption(option);",
];

for (const snippet of requiredSnippets) {
  if (!selectSource.includes(snippet)) {
    throw new Error(`AppSelect dialog portal interaction guard is missing: ${snippet}`);
  }
}

const menu = selectSource.match(
  /createPortal\(\s*<DismissableLayerBranch asChild>\s*<div\b([\s\S]*?)>[\s\S]*?<\/DismissableLayerBranch>,\s*document\.body/,
)?.[1];
if (!menu || !/className=(?:"app-select-menu select-menu-content"|\{`app-select-menu select-menu-content(?:\$\{|`))/.test(menu)) {
  throw new Error(
    "AppSelect portal menu should be wrapped in DismissableLayerBranch so Radix dialogs treat it as an interactive branch.",
  );
}

if (!/onClick=\{\(event\) => \{[\s\S]*event\.preventDefault\(\);[\s\S]*event\.stopPropagation\(\);[\s\S]*chooseOption\(option\);[\s\S]*\}\}/.test(selectSource)) {
  throw new Error("AppSelect option click should select the option, not only stop the event.");
}

if (!/function handleMenuWheel\(event: ReactWheelEvent<HTMLDivElement>\)[\s\S]*scrollTop[\s\S]*event\.deltaY[\s\S]*event\.preventDefault\(\);[\s\S]*event\.stopPropagation\(\);/.test(selectSource)) {
  throw new Error("AppSelect portal menu should own wheel scrolling inside modal scroll locks.");
}

if (!/\.app-select-menu\s*\{(?:(?!\n\})[\s\S])*pointer-events:\s*auto;(?:(?!\n\})[\s\S])*\n\}/.test(styleSource)) {
  throw new Error(
    "AppSelect portal menu should opt back into pointer events inside Radix modal dialogs.",
  );
}

const selectedStyleMatch = styleSource.match(
  /\.app-select-item\[aria-selected="true"\]\s*\{(?:(?!\n\})[\s\S])*\n\}/,
);
if (!selectedStyleMatch) {
  throw new Error("AppSelect should define a selected option style.");
}
const selectedStyle = selectedStyleMatch[0];
if (!/\bcolor:\s*var\(--mx-text\);/.test(selectedStyle) ||
    !/background:\s*color-mix\(in srgb, var\(--mx-primary\) 10%, var\(--mx-panel\)\);/.test(selectedStyle)) {
  throw new Error("AppSelect selection must keep normal text contrast and a subtle accent tint on the panel.");
}

console.log("AppSelect source check passed.");
