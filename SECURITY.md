# Security

Please report vulnerabilities privately: the repository's **Security** tab → **Report a vulnerability**.

Worth a look: Rodoslov opens files made by others (`.atdb`, `.ged`, archives), and its optional assistant listens on a local
socket (off by default, readable by the current user only). The window is cut off from the network;
the only requests are the check for a new version, off until the user agrees, and its download ([docs/design/updates.md](docs/design/updates.md)).
On a Mac an update must carry our Developer ID signature.
