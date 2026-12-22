# Security

Please report vulnerabilities privately: the repository's **Security** tab → **Report a vulnerability**.

Worth a look: Rodoslov opens files made by others (`.atdb`, `.ged`, archives), and its optional assistant listens on a local
socket (off by default, readable by the current user only). The app makes no network requests.
