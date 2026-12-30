# Hello World in TypeScript

> **Status: NOT IMPLEMENTED.** Sample for checking the SPView panel.

**Spec:** `docs/superpowers/specs/2026-12-30-hello-typescript-design.md`

Work in this checkout, without a worktree, subagents or commits.

- [ ] **Step 1:** Create `hello.ts` in the repository root:

```ts
export function hello(name: string): string {
  return `Hello, ${name}!`;
}

console.log(hello('World'));
```

- [ ] **Step 2:** Run `node hello.ts`. Expected output: `Hello, World!`
- [ ] **Step 3:** If the output matches, delete `hello.ts`. If it does not, keep the file and report the output.
- [ ] **Step 4:** Tick these steps and change the status line in this plan and its spec to `> **Status: IMPLEMENTED.** Checked and removed.`
