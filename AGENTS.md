# Agents instructions

##ignore folders:
- data
- .idea
- .github

## Comments
avoid adding comments in code files;
instead, prefer to use proper naming, clear structure
drop comments such as /*------------------------*/ in favor of more modular code and helper functions

# Documentation

- Use simple markdown files
- use simple formatting - headings, lists
- avoid tables and complex structures unless necessary

## Memory

After every code change, update `MEMORY.md`:
- mark fixed issues as resolved (strikethrough + short description of what was done)
- when requested to update the memory file, drop resolved issues from the list after 3 sessions
- mark major refactorings as resolved (strikethrough + short description of what was done)
- when requested to update the memory file, drop major refactorings from the list after 5 sessions
- add new issues discovered during the session
- update affected rows in the architecture table if files were added, removed, or changed in responsibility
- bump `_Last updated_` to today's date and session number

## Code

- strictNullChecks is intentionally not enabled
- doNothing() is a helper that returns `undefined` and is used to express intentional no-ops
