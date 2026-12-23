## JNotes 1.15.2

- Fix swipe-to-complete and swipe-to-tab gestures on the Movies subview so movie cards behave identically to standard to-do items.
- Fix right-swipe from To-do (Tasks, Books, and Movies) to navigate to Journal first instead of skipping to Notes.
- Center the Tasks, Books, and Movies pills at the top with equal spacing above and below, and align default scroll positions across all three subviews so the pills stay in place when switching.
- Make the Currently reading summary card full standard width with italicized book titles and a larger "Currently reading" heading.
- Add a 3-dot settings button on Currently reading cards in Books to open the wider full book editor; tapping elsewhere on the card opens a quick progress update dialog.
- Differentiate the Status and Medium selector pills in the book editor with distinct theme-tinted colors.
- Align checkbox spacing on to-do creation and move the movie emoji after "Movie" (`Movie 🎬`) to match the other tags.
- Auto-populate the in-app "What's new" popup directly from `releases/NOTES.md` at build time so patch notes never go stale.
- Automatically check for newer app releases on startup with one-tap download and install when an update is available.
