# Console

The console is a second front end on the same machine: Cyberspace as tiles, dials and records, for touch first. The terminal is the other. Standby asks which one to start, and the choice is kept in `csterm.mode` for the next warm boot.

## Two grids, one CRT

The console does not go through the pty. Programs there speak a byte stream of keys and ANSI, and taps, drags and a grid that changes shape would have to be added to a contract that also has to hold over ssh.

It draws on a `Term` of its own instead. `Screen.show({ term, aspect, params })` puts that grid on the CRT and `Screen.show(null)` puts the terminal's back. The terminal's grid keeps its size, since nothing resizes a tty after boot, and is still written while it is covered, so the shell and its jobs run on.

The terminal's face is 4:3. The console's is the canvas: `aspect` reaches the composite shader as `uAspect`, and the grid is cut so its pixels come out square. A phone gets 36 columns of Terminus 10x20, a window from 88 columns up gets Terminus 8x16 and the wide layout. A soft keyboard shortens the canvas and the grid is cut again.

`CRT.locate()` maps a point on the canvas to the raster with the shader's own barrel warp, so a tap lands on the cell drawn there.

## Parts

- `apps/console` holds the screens. It has no DOM and draws on a cell grid, so `spikes/console-drive.ts` runs all of it headless.
- `app/src/desk.ts` is its host: the grid's size, the pointer, the text input, and the way to the terminal and back.
- `apps/cyberspace/src/data.ts` exports the records, streams and geometry the terminal programs use. The console takes them from there and has no request logic of its own beyond which route a screen reads.

## A screen

A view (`apps/console/src/view.ts`) provides a fixed head, a body that scrolls, a fixed foot, an optional rail to the right, and at most two actions for the key row. `console.ts` draws each part on a page of its own and copies the visible rows onto the grid. Regions that take a tap are registered while drawing, with an id that holds the keyboard focus across redraws.

Streams, timers and presence run between `enter()` and `leave()`. Both are called when a view is covered by another and when the console is hidden, so nothing listens behind the terminal.

## Text

A field is a transparent `textarea` laid over the place the console draws it. The browser does the editing, selection, paste and soft keyboard; the console draws the value and the caret. The input is set in the same cell size, so a tap puts the caret on the right character.

## Programs

Login, chess, DOOM, the editors and the config box open in the terminal: `terminal(line)` waits until a shell is reading, hides the console and starts the line as a job. When no job holds the terminal any more the console comes back 1.2 s later. TTY goes to the shell and stays there; `console` returns.

## Limits

- An entry written here has no title, topics or flags. `feed` has them.
- The idle screensaver does not start over the console.
- Pictures are drawn in a thread and on a member's card, not in the feed list or in chat.
