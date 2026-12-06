<p align="center">
  <img src="public/favicon.svg" alt="Stitch" width="96" height="96">
</p>

<h1 align="center">Stitch</h1>

<p align="center">
  Turn chapter MP3s into one M4B audiobook, right in your browser.
</p>

<p align="center">
  <a href="https://wyatt-davis.github.io/Stitch/"><strong>Open the live app</strong></a>
</p>

<table>
  <tr>
    <td><img src="docs/screenshots/drop.png" alt="The Stitch homepage, with a drop box that says Drop MP3s, cover art, or folders" width="280"></td>
    <td><img src="docs/screenshots/chapters.png" alt="A book named The Sample Voyage by Ada Lovelace, with three chapters, a cover, and a Stitch It button" width="280"></td>
    <td><img src="docs/screenshots/batch.png" alt="A batch of Harbor Light and Open Water, with an Already M4B note for a third book" width="280"></td>
  </tr>
  <tr>
    <td align="center">Drop the files.</td>
    <td align="center">Check the book, then stitch it.</td>
    <td align="center">Queue a folder of books.</td>
  </tr>
</table>

## Features

- **One book:** drop chapter MP3s, a cover image, or a folder. Stitch reads the title, author, narrator, and chapter names from the files.
- **Chapter names:** names already in the files are kept. Stitch can also look them up from the title and author, take them from a listing link, or split the audio at long silences.
- **Edit:** drag a row to reorder it. Edit renames or removes a chapter. Undo puts a change back.
- **Cover:** from the MP3s, from a picture you add, or from the matched listing.
- **Stitch It:** writes an `.m4b` with chapters, a cover, and the title, author, and narrator. Keep the tab open until it finishes, then download the file.
- **Recent books:** finished books stay in this browser, so you can download one again.
- **Batch:** several books become a queue, in series order when a name gives a place. An `.m4b` already in the folder is listed under Already M4B and is not queued. Start batch runs the queue, one chapter-name lookup at a time.
- **Download HTML:** on the website, the menu saves a single `stitch.html` you can open in a browser.
- **On a phone:** the page asks you to open Stitch on a computer.

## How to use

### On the website

1. Open [wyatt-davis.github.io/Stitch](https://wyatt-davis.github.io/Stitch/).
2. Drop the chapter MP3s, a cover image, or a folder. You can also click the box and choose files.
3. Check the chapter names, title, author, and narrator. Drag a row to reorder it.
4. Click **Stitch It**.
5. Download the M4B.

Open the file in an audiobook app. On a Mac, double-click it to add it to Books.

A folder that is one book opens on its own. Several books, or **Batch (folder)** in the menu, line up in the queue. **Start batch** makes them one after another. **Stop after this book** finishes the one that is running.

Chrome or Safari is the fast path. Another browser may say it can't do this, or that a book longer than 30 minutes will take a while.

## Privacy

Stitch runs in your browser, with no account, tracking or analytics. Audio never leaves your device; only the title and author are sent online to find chapter names and a cover.
