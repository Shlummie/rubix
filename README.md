# Rubix

A Rubik's cube simulator and solver for any size from 2×2×2 to 1000×1000×1000, in the browser.

- Turn layers by dragging, with the keyboard, or by typing moves such as `R U' 3Rw 2-5L`.
- Solve any cube from its stickers alone: fewest possible turns on 2×2×2, about 20 on 3×3×3, and around 6 million on 1000×1000×1000.
- Scramble, undo, rewind and time your own solves. Each size keeps its own saved cube.

## Run it

You need [Bun](https://bun.sh) and a browser with WebGL 2.

```sh
bun install
bun run build
```

Then open `dist/index.html`. It is one self-contained file that works offline.

`bun test` runs the tests and `bun run check` checks the types.

## How it stays fast

- Every turn touches only the stickers along its layers' edges, because faces are stored unturned beside a rotation count.
- The cube is drawn as at most three boxes at any size. A shader draws the stickers from a texture.
- The solver places corners and middle edges first, then the other edges in 3-cycles, then centres a row at a time.

## Licence

MIT, see [LICENSE](LICENSE). The bundled Rubik font is under the SIL Open Font License, see [src/rubik-LICENSE.txt](src/rubik-LICENSE.txt).
