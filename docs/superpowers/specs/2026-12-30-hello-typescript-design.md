# Hello World in TypeScript

> **Status: NOT IMPLEMENTED.** Sample for checking the SPView panel.

## Goal

Show that an agent started from the panel can write, run and clean up a small TypeScript program.

## Behaviour

- `hello.ts` exports `hello(name: string): string`, which returns `Hello, <name>!`.
- Running `node hello.ts` prints `Hello, World!`.
- `hello.ts` is deleted after the check passes, so the repository ends without it.

## Constraints

- Node 22.18 or later runs the file directly: no packages, build step or config files.
