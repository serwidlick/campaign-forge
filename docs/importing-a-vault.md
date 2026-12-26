# Importing an Obsidian vault

Turn an Obsidian vault, or any folder of Markdown files, into linked campaign pages. The app reads the folder and never changes it. Nothing is sent over the network, and no assistant key is needed.

Update Campaign Forge on every GM computer first. Older versions open imported pages, but their editor can rewrite Obsidian syntax such as `[[links]]` and callouts when you edit a page.

## Import a vault

1. On the computer that holds the campaign, open the **Import** menu above the element list and choose **Obsidian vault or Markdown folder**.
2. Choose the vault folder. It must be outside the campaign folder. If the vault is in a cloud drive, reading it can download files that are not on your computer yet.
3. Review the notes, listed by folder. Nothing is written to the campaign yet. Closing the app here means scanning again.
4. Press **Import**. The button says how many pages and files it will add.
5. Read the report. Reopen it later from the **Import** menu.

You can cancel until the last step, when the files are moved into place. If the app or computer stops during that step, the import finishes the next time you open the campaign.

## Review

**Kind.** The app suggests a kind from a `type` or `kind` property, then the folder name, then a tag. Notes without a suggestion become a Note. Change that for all of them at once at the top, for a folder in its heading, or for one note on its row. A character is imported as an NPC.

**Links that match several notes.** Open the note and choose which one each link means, or **Leave as written**. **Use for every link with this name** applies your choice across the vault. The import waits until every included note is settled.

**Already in campaign.** A note with the same kind and name as a page you have is skipped. Choose **Create a separate page** to import it anyway.

**Warnings.** Look for hidden comments, revealing tags and **Players know** headings. These matter when you later share the page.

Open a note to compare the original with the page it will make.

## What changes in the text

| In the vault                         | In the campaign                                     |
| ------------------------------------ | --------------------------------------------------- |
| `[[Ivel]]`, `[Ivel](NPCs/Ivel.md)`   | A link to the page                                  |
| `[[Ivel#Debts]]`                     | A link to the page, labelled **Ivel › Debts**       |
| `![[Ivel]]`                          | A link. The other note is not copied in.            |
| `![[ivel.png]]`                      | The picture is copied and the Markdown points to it |
| `![[Handbook.pdf]]`                  | A link to a new Document page holding the PDF       |
| `#harbour` and the `tags` property   | Page tags. Tags in the text also stay there.        |
| Callouts, footnotes, comments, maths | Unchanged. These pages open as Markdown source.     |
| Links to notes that are not imported | Unchanged. The report lists them.                   |

Body pictures appear as Markdown in the editor, not as images. Tick **Use the first picture as the portrait** to show one on each new page.

PNG, JPEG, WebP, GIF and PDF files are copied when an included note uses them. SVG, AVIF, BMP, audio, video, canvas and base files stay in the vault. So do notes over 8 MB, notes that are not UTF-8 text, and anything behind a symbolic link or junction. A vault can have up to 20,000 notes.

## Privacy

Every new page starts private, whatever the note says. Only its tags are taken from its properties. The rest, including any `shared` or `secret` property, is kept in the [import record](your-files.md#import-records) and never sent to players.

You can read them on the page under **Imported properties**. **Copy to notes** adds them to the page itself, where the usual [sharing rules](playing-at-the-table.md#what-players-see) apply.

Before sharing an imported page, check it in **Preview**. Without a **Players know** section, players receive the whole body, including `%%comments%%`.

## Import again

Choose the same folder and confirm that it is the same vault. The app compares each note with the page it made.

| Note                        | Page                 | What happens unless you choose otherwise                         |
| --------------------------- | -------------------- | ---------------------------------------------------------------- |
| New                         | None                 | Imported                                                         |
| No change                   | Any                  | Skipped                                                          |
| Changed                     | Text not edited here | The text, imported tags and properties are updated               |
| Changed                     | Shared               | Kept if the update would change its text or tags                 |
| Changed                     | Text edited here     | Kept. Choose **Replace my edits** or **Create a separate page**. |
| Changed                     | Deleted here         | Skipped                                                          |
| Renamed, with the same text | Any                  | You say whether it is the same note                              |
| No longer in the vault      | Any                  | Kept and listed in the report                                    |

An update keeps the page's name, kind, sharing, portrait, links to it and the tags you added. An import never deletes a page. If a PDF changed, its Document keeps the old file and the report says so.

## If something goes wrong

- **A note changed after it was scanned.** Nothing was imported. Choose the folder again.
- **The campaign changed during the review.** Nothing was imported. Press **Check again**, review the changes and import.
- **An import stopped partway.** Files it was writing were changed before it could finish. The app leaves everything as it is and lists the files under **Import**. Compare them with a [backup](your-files.md#backups-and-cloud-drives), then delete the `imports/.staging-…` folder it names.
