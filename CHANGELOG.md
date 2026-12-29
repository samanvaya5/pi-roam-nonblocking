## [0.2.0]

### Changed

- Renamed: the plugin is now `background` (was `company.nonblocking`), title "Background commands", namespace
  `background` — the tools are `background__run`, `background__list`, `background__output`, `background__stop`.

## [0.1.0]

### Added

- The `background` namespace in every Pi Roam session: `run` (starts a shell command in the background and
  answers at once; a message arrives when it ends), `list`, `output`, `stop`.
- A prompt section telling agents to use it for slow commands instead of holding their loop.
