# NoteClean — заявка о ложном срабатывании (false positive) Microsoft

Текущая сборка: `NoteClean-1.2.15.exe`
Размер: 1 788 928 байт
SHA-256: `48F12CA74B3E2B457EBE1F1A9572D20334F66407EAD57A2EE9CEA1D73FBA654A`

VirusTotal по 1.2.15 ещё не проверялся (загрузите файл или проверьте по хешу).
На предыдущей сборке 1.2.11 (`BF901B1C…A86E9`) было: exe — **1/68** (только
Microsoft ML `Trojan:Win32/Wacatac.C!ml`, эвристика без сигнатуры; на 1.2.9
было `B!ml`), Kaspersky чист; APK — **0/65** (все вендоры чистые).
Предыдущая проверенная сборка 1.2.9 (`F9385A3B…6E5DAC`) —
**1/69**: только Microsoft (`Trojan:Win32/Wacatac.B!ml`), эвристика/ML без
сигнатуры; **Kaspersky чист**. Более ранние сборки 1.2.9: `61C1CFCE…0AE4A` —
2/68, `EE89815D…94FA` — 2/68 (Kaspersky `VHO:Trojan-Spy.Win32.Stealer.gen`,
Microsoft `Program:Win32/Wacapew.C!ml` / `Trojan:Win32/Wacatac.B!ml`). APK
`NoteClean-1.2.12.apk` (SHA-256 `AC900899…290B7B`) и предыдущий
`NoteClean-1.2.9.apk` (SHA-256
`7943DEFBCDE7FF052F69D6C1A00EA60A04E27EB0D38D94B811FDEDDE4BA6BD3F`) — **0/65** и
**0/66** соответственно; Defender на 1.2.15 exe/apk — `found no threats` (на 1.2.12–1.2.14 тоже).
Локальный Microsoft Defender с актуальными сигнатурами на всех сборках exe
угроз не находит.

Страница VirusTotal текущей сборки:
`https://www.virustotal.com/gui/file/48F12CA74B3E2B457EBE1F1A9572D20334F66407EAD57A2EE9CEA1D73FBA654A`

---

## Microsoft (WDSI) — основная заявка

Форма: https://www.microsoft.com/en-us/wdsi/filesubmission
Выбрать: «Software developer» (или «I believe this file is incorrectly detected»),
приложить `NoteClean-1.2.15.exe`. Поле комментария:

```text
False positive: NoteClean 1.2.15 (single-file Rust/WebView2 desktop app)

File: NoteClean-1.2.15.exe
SHA-256: 48F12CA74B3E2B457EBE1F1A9572D20334F66407EAD57A2EE9CEA1D73FBA654A
Size: 1,788,928 bytes
Version: 1.2.15
Detected as: Trojan:Win32/Wacatac.C!ml (previous builds were also flagged as
Trojan:Win32/Wacatac.B!ml / Program:Win32/Wacapew.C!ml)
Vendor: Microsoft Defender / VirusTotal

NoteClean is a local, portable encrypted notes application for Windows
written in Rust with the system WebView2 runtime. It has no telemetry, no
analytics, no auto-update and no socket/HTTP client code of its own. The only
network use is an opt-in built-in link viewer: when the user explicitly clicks
an http/https link in a note, the page is shown in a separate isolated child
WebView2 with its own data folder ("data/browser"), without access to the
application's data or IPC bridge. Data is stored only in a "data" folder next
to the executable and is encrypted locally with AES-256-GCM (Argon2id key
derivation).

The binary is unsigned and newly compiled, which we believe triggers the ML
heuristic. The UI is embedded in the executable and rendered by WebView2;
the app also supports optional Bluetooth LE synchronization with its own
Android app. It does not access browsers, browser profiles, cookies, saved
passwords, cryptocurrency wallets, or messaging apps, and it does not install
services, scheduled tasks, or autostart entries.

Please review the file and whitelist this false positive.
```

---

## Kaspersky — не требуется (сборка 1.2.9 и новее чистые)

На сборках 1.2.9 (финальной) и 1.2.10 Kaspersky на VirusTotal не детектирует.
Текст ниже оставлен на случай, если локальный Kaspersky всё ещё ругается на
старые копии (до 1.2.9).

Страница: https://opentip.kaspersky.com/ (кнопка «I think this file is safe»)
либо форма ложного срабатывания на https://support.kaspersky.com/, либо письмо
на `newvirus@kaspersky.com` (архив с паролем `infected`). Текст:

```text
Subject: False positive - NoteClean 1.2.15 (VHO:Trojan-Spy.Win32.Stealer.gen)

Hello,

Older builds of our unsigned desktop application were detected on VirusTotal
as "VHO:Trojan-Spy.Win32.Stealer.gen". We believe this is a heuristic false
positive. Our latest builds are already reported clean by Kaspersky on
VirusTotal, but local scans of older copies may still alert.

File: NoteClean-1.2.15.exe
SHA-256: 48F12CA74B3E2B457EBE1F1A9572D20334F66407EAD57A2EE9CEA1D73FBA654A
Size: 1,788,928 bytes
Version: 1.2.15

What the application is:
NoteClean is a portable encrypted notes/notebook app for Windows written in
Rust and rendered with the system WebView2 runtime. It stores notes only in a
local "data" folder next to the executable, encrypted with AES-256-GCM and
Argon2id, with an authenticated integrity manifest. It has no network code of
its own, no telemetry, no analytics, no auto-update, no browser integration and
no browser credential/wallet access. Links clicked by the user in a note may
be shown in a built-in isolated child WebView2 (separate data folder, no access
to app data). It uses the clipboard only for its own
Copy/Paste user actions (the clipboard is opened only after an explicit UI
command), and it reads/writes only its own "data" folder. Bluetooth LE is used
only for optional synchronization with the companion Android app. There are no
services, drivers, scheduled tasks, autostart entries or code-injection features.

We would be grateful if you could review the file and remove the false positive.

Thank you.
```

---

## После ответа Microsoft

1. Нажать «Reanalyze» на странице VirusTotal для `48F12CA7…A654A`.
2. Если Defender всё ещё ругается локально — до снятия вердикта добавить
   папку с `NoteClean-1.2.15.exe` в исключения.
3. Если появится сертификат Authenticode — подписать exe (пересборка не нужна,
   `signtool sign /fd SHA256 /tr ... /td SHA256 /f cert.pfx NoteClean-1.2.15.exe`).
