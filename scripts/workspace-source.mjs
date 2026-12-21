import { readFileSync } from "node:fs";
import ts from "typescript";

const path = "src/features/layout/WorkspaceShell.tsx";
export const workspaceShell = readFileSync(path, "utf8");
const source = ts.createSourceFile(path, workspaceShell, ts.ScriptTarget.Latest, true);
const shell = source.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "WorkspaceShell",
);

// A match in a neighboring handler must not satisfy a check for this handler.
// Use the parsed declaration so destructured parameters and JSX do not change the bounds.
export function workspaceFunction(name) {
  const fn = shell?.body?.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  if (!fn?.body) throw new Error(`Missing WorkspaceShell function: ${name}`);
  return fn.getText(source);
}
