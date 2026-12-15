import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Screens take every word from the dictionary, so switching to Tamil changes the whole page. This reads each
 * screen's source and reports words typed straight into it.
 */
const WORD = /\p{L}{2,}/u;
const SPOKEN_ATTRIBUTES = new Set(['aria-label', 'placeholder', 'title', 'alt', 'label', 'hint', 'empty', 'accessibilityLabel', 'accessibilityHint']);

export function typedWords(source: string, file = 'screen.tsx'): string[] {
  const found: string[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const textOf = (e: ts.Node): string[] => {
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isTemplateExpression(e)) return [e.head.text, ...e.templateSpans.map((s) => s.literal.text)];
    if (ts.isConditionalExpression(e)) return [...textOf(e.whenTrue), ...textOf(e.whenFalse)];
    if (ts.isParenthesizedExpression(e)) return textOf(e.expression);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      // `ready && x` shows x; `a ?? b`, `a || b` and `a + b` can show either side. A comparison shows nothing.
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return textOf(e.right);
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.PlusToken) return [...textOf(e.left), ...textOf(e.right)];
    }
    return [];
  };
  const report = (node: ts.Node, words: string[]) => {
    for (const w of words) if (WORD.test(w)) found.push(`${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${w.trim()}`);
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) report(node, [node.text]);
    else if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) report(node, textOf(node.expression));
    else if (ts.isJsxAttribute(node) && SPOKEN_ATTRIBUTES.has(node.name.getText()) && node.initializer) {
      const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (value) report(node, textOf(value));
    }
    // The phone app's pop-up questions: Alert.alert('title', 'text', [{ text: 'button' }]).
    else if (ts.isCallExpression(node) && node.expression.getText() === 'Alert.alert') for (const a of node.arguments) report(a, textOf(a));
    else if (ts.isPropertyAssignment(node) && node.name.getText() === 'text') report(node, textOf(node.initializer));
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

function screens(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return screens(path);
    return path.endsWith('.tsx') ? [path] : [];
  });
}

describe('screens', () => {
  it('notices words typed into a screen, wherever they are', () => {
    expect(typedWords('const a = <p>Hello there</p>;')).toHaveLength(1);
    expect(typedWords('const a = <p>{busy ? "Saving" : t.save}</p>;')).toHaveLength(1);
    expect(typedWords('const a = <p>{`${n} cars`}</p>;')).toHaveLength(1);
    expect(typedWords('const a = <input placeholder="Your name" />;')).toHaveLength(1);
    expect(typedWords('Alert.alert("Are you sure?", t.body, [{ text: "Yes" }]);')).toHaveLength(2);
    expect(typedWords('const a = <p className="text-sm">{t.title} · {n} → ₹</p>;')).toEqual([]);
  });

  it('ignores codes that are only compared, but still sees what gets shown', () => {
    expect(typedWords('const a = <div>{v.status === "awarded" && <b>{t.confirm}</b>}</div>;')).toEqual([]);
    expect(typedWords('const a = <p>{ready && "Saved"}</p>;')).toHaveLength(1);
    expect(typedWords('const a = <p>{name ?? "Unknown car"}</p>;')).toHaveLength(1);
    expect(typedWords('const a = <p>{(late ? "Overdue" : t.due)}</p>;')).toHaveLength(1);
  });

  it('every screen takes its words from the dictionary', () => {
    const root = join(__dirname, '../../../apps');
    const files = [...screens(join(root, 'partners-web/src')), ...screens(join(root, 'dealer/src')), join(root, 'dealer/App.tsx')];
    const typed = files.flatMap((file) => typedWords(readFileSync(file, 'utf8'), file).map((w) => `${relative(root, file)}:${w}`));
    expect(typed).toEqual([]);
  });
});
