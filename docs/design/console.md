# Console

The console is a second front end on the same machine: Cyberspace as tiles, dials and records, for touch first. The terminal is the other. Standby asks which one to start, and the choice is kept in `csterm.mode` for the next warm boot.

## Booting

On a phone standby and the boot sequence are drawn on the console's grid (`Desk.stage()`), so the screen fills the canvas from page load. Choosing the console opens it at once, with no boot sequence, on every device. Choosing the terminal plays the sequence and then `Desk.unstage()` puts the 4:3 face and the key bar back. The key bar is hidden until then, so a tap skips the sequence as `^C` does.

## Two grids, one CRT

The console does not go through the pty. Programs there speak a byte stream of keys and ANSI, and taps, drags and a grid that changes shape would have to be added to a contract that also has to hold over ssh.

It draws on a `Term` of its own instead. `Screen.show({ term, aspect, params })` puts that grid on the CRT and `Screen.show(null)` puts the terminal's back. The terminal's grid keeps the size it booted with and is still written while it is covered, so the shell and its jobs run on.

Booted into the console, the terminal is cut to the console's size before the shell starts (`matchConsole()` in main.ts), so a program opened from a tile fills the same screen: 44 columns on a phone, above the key bar. While the soft keyboard is up, a program that has set `tty.onResize` (`edit`, `directory`) gets a shorter grid and keeps its footer in view. For any other the canvas keeps its size and is moved to show the caret. It comes up by itself only for the editors; the key bar has an Enter for the rest.

Booted into the terminal, the terminal's face is 4:3. The console's is the canvas: `aspect` reaches the composite shader as `uAspect`, and the grid is cut so its pixels come out square. A phone gets 36 columns of Terminus 10x20, a window from 88 columns up gets Terminus 8x16 and the wide layout. A soft keyboard shortens the canvas and the grid is cut again.

`CRT.locate()` maps a point on the canvas to the raster with the shader's own barrel warp, so a tap lands on the cell drawn there.

## Parts

- `apps/console` holds the screens. It has no DOM and draws on a cell grid, so `spikes/console-drive.ts` runs all of it headless.
- `app/src/desk.ts` is its host: the grid's size, the pointer, the text input, and the way to the terminal and back.
- `apps/cyberspace/src/data.ts` exports the records, streams and geometry the terminal programs use. The console takes them from there and has no request logic of its own beyond which route a screen reads.

## A screen

A view (`apps/console/src/view.ts`) provides a fixed head, a body that scrolls, a fixed foot, an optional rail to the right, and at most two actions for the key row. `console.ts` draws each part on a page of its own and copies the visible rows onto the grid. Regions that take a tap are registered while drawing, with an id that holds the keyboard focus across redraws.

Streams, timers and presence run between `enter()` and `leave()`. Both are called when a view is covered by another and when the console is hidden, so nothing listens behind the terminal.

## Reload

`Console.park()` gives the open screens as JSON and `Desk.park()` stores it in `csterm.console.parked` when the page is hidden or left. Each view names itself with `mark`, and `Console.make()` opens a view from a mark. With it go the scroll row, the caret, the text of a single-line field and a chess game against the machine. A view without a mark (login, the room list, a page of bars) comes back as the screen under it.

The index is up until the saved session has resumed, then the stack is put back for the same member only. Opening anything before that drops it. `View.seek` holds the scroll row until enough of the body has loaded. After 10 minutes away (`COLD_AFTER`) the console starts at the index.

An online chess game is not rejoined.

## Text

A field is a transparent input laid over the place the console draws it: a `textarea` for text, and an `input` each for the e-mail, the password and the two-factor code, in one form so password managers find them. The browser does the editing, selection, paste, autofill and soft keyboard; the console draws the value and the caret. The input is set in the same cell size, so a tap puts the caret on the right character.

## Login

`views/login.ts` runs the steps of `login` without the terminal: e-mail and password, the two-factor code, and the previous password when the home's key is wrapped under it. Both take the steps from `apps/cyberspace/src/login.ts`. A tile or key that needs an account opens the login first and then what was tapped. It is drawn like the others.

A login changes the session, which resets the console's stack of views. A view with `holds` set is kept through it, since the login still has steps to run.

The logout is on the member's own card, reached from PROFILE on a narrow index and from the name in the masthead on a wide grid. The host runs it in the order `logout` does: jobs killed, a last home sync, the home's key cleared, then the session.

## Chess

`chess.ts` is the table: the game, the machine and the online room, with no drawing. It belongs to the console, so a game is kept while another screen is open; a machine game pauses, an online one goes on and a move is announced. `views/chess.ts` draws it. A piece is tapped or dragged (`Drag.start` declines a press that is not on one). Rules, clocks, notation and the online service are in `apps/cyberspace/src/chess`, shared with `chess` in the terminal.

## Files

`views/files.ts` lists the home and edits one file of up to 64 KB. The host gives it `list`, `read` and `write` over the same mounts the shell uses. Unsaved text is kept with the drafts, under the path, so leaving the editor or the page loses nothing.

The text input over a scrolled text is scrolled by the same rows, and a finger that moves on it scrolls the console, not the input.

## Members

`views/directory.ts` is the grid of members with a picture, and `MemberView` the page of one. `ties.ts` holds the follow, mute and block lists for the session.

## Config

`views/config.ts` draws the same `Setting` list as the terminal's F1 box (`app/src/settings.ts`), so a setting is defined once. The control follows from its shape: `level` values are a fader, `on` and `off` a switch, up to six short values keys, and longer lists and the children of a group a stepper. A setting whose value has a `tune` spec gets a key to a page of bars. Font, grid, screensaver and extra keys change nothing in the console and are left to the F1 box.

A drag can name an `axis`. A press that sets off the other way scrolls the page instead, so a page full of bars still scrolls.

## Programs

DOOM, and a file too large for the console's editor, open in the terminal: `terminal(line)` waits until a shell is reading, hides the console and starts the line as a job. When no job holds the terminal any more the console comes back 1.2 s later. The console has no key for the shell itself: standby is where the terminal is chosen, and `console` returns from it.

## Limits

- An entry written here has no title, topics or flags. `feed` has them.
- The idle screensaver does not start over the console.
- Pictures are drawn in a thread and on a member's card, not in the feed list or in chat.
