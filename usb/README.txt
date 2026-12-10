KANVAS (portable)

Start it
  Windows:  double-click "Start Kanvas (Windows).bat"
  Mac:      double-click "Start Kanvas (Mac).command"
            The first time, macOS may refuse to open it. Right-click it, choose Open, then Open again.
  Linux:    run ./"Start Kanvas (Linux).sh" in a terminal

Your browser opens on the board. Keep the window that appears open while you use Kanvas.
To stop, press Ctrl+C in that window (or close it), then wait for
"All changes are saved" before unplugging the drive.

What's where
  data\       your boards (board.json). Copy this folder to back them up.
               To show pictures in card notes, make a folder data\files, put
               pictures in it, restart Kanvas, and write ![Draft](/files/draft.png)
               in a note.
  app\        the program. Replace this folder to update Kanvas; data is never touched.
  runtime\    a copy of Node.js for each kind of computer.

Kanvas is open source under the MIT license. See app\LICENSE and app\README.md.
