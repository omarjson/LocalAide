# Requirements: 0.2.6 bug-fix round 2

Found by running the rebuilt 0.2.6 draft on an Intel Mac with 32 GB.

- **R1** The model list loads. An audit write must never break the feature it audits. Databases from earlier builds get the missing `cloud_audit` columns.
- **R2** Voice input never fails silently. A missing or refused microphone, a busy microphone, an unreachable speech backend and a missing speech engine each show a clear message.
- **R3** The microphone button sits beside Send in the composer.
- **R4** Free, available and total RAM and the models budget match what macOS Activity Monitor shows. The budget comes from available memory.
- **R5** A mermaid diagram that cannot be drawn fails once, shows its source with one short note, and is never retried on scroll or remount.
- **R6** The update banner never offers a version that is not newer than the running one.
- **R7** "ResizeObserver loop completed with undelivered notifications" is never shown as "Something went wrong", and the observers that cause it do not loop.
