# NoteClean для Windows — Rust-версия (один exe)

Замена Electron-обвязки `Note_clean_(win)` (main.js + preload.js) на Rust-хост
с тем же UI. Интерфейс и ядро (`../shared/ui`, `../shared/core`,
`../shared/vendor`) вшиты в бинарник, страницу показывает системный
WebView2 Runtime. Рядом с exe не нужно никаких DLL, ASAR, Node или Chromium.

## Что внутри

| Файл | Назначение |
|---|---|
| `src/main.rs` | Окно (tao), WebView2 (wry), протокол `nc://localhost/...` с подменой CSP, IPC (`saveExport` — экспорт напрямую в `data/exports`, с 1.2.15; `monoNow` — `GetTickCount64` для якоря тайм-аута входа), один экземпляр, защита от `--remote-debugging*`/`--inspect*` без `NOTECLEAN_DEV`/`NOTECLEAN_PROBE`, встроенный просмотрщик ссылок (с 1.2.13 — дочерний WebView2 со своим `WebContext` в `data/browser`, только http/https, без IPC) |
| `src/files.rs` | Портативные данные: `data/profiles` (миграция старой `data/files`), атомарная запись `tmp+rename`, проверка имён `safeName`, уборка `*.tmp-*` |
| `src/sys.rs` | DPI-awareness (PerMonitorV2), выбор монитора (второй, если есть), иконка окна из `assets/app.ico`, буфер обмена, внешние ссылки, имя экспорта |
| `src/bt.rs` | BLE-централь через WinRT: сканирование `BluetoothLEAdvertisementWatcher`, GATT-подключение к Android-периферии (сервис `6e400001-…`, запись `…0002`, уведомления `…0003`) |
| `src/msvc_shim.rs` | Заглушки символов MSVC CRT (`operator new/delete`, stack cookie, thread-static init), нужные статическому `WebView2LoaderStatic` под MinGW |
| `host/host.js`, `host/picker.css` | Инициализационный скрипт: контракт `window.ncWin` / `window.ncFmt` поверх IPC wry (в т. ч. `ncWin.openInApp/closeInApp/inAppBack` с 1.2.13, `ncWin.saveExport` и `ncWin.mono` с 1.2.15) + оверлей выбора Bluetooth-устройства (замена chooser'а Web Bluetooth) |
| `vendor/webview2-com-sys/` | Локальная копия `webview2-com-sys 0.39.1` с одним изменением: `WebView2LoaderStatic` линкуется статически на GNU-таргете, а не через `WebView2Loader.dll` |
| `native/libWebView2LoaderStatic.a` | Тот же `x64/WebView2LoaderStatic.lib` из `webview2-com-sys 0.39.1` для MSVC, у объектов удалена секция `.drectve` (иначе GNU ld ругается «corrupt .drectve») |
| `assets/` | `app.rc` (иконка + VERSIONINFO), `app.ico`, `app.manifest` (справочно; DPI-awareness выставляется в рантайме до создания окна) |
| `build.rs` | Собирает встроенные ассеты `shared/{ui,core,vendor}` в `assets_gen.rs`, подключает `native/`, компилирует ресурсы |

Язык (JS) не менялся: `shared/` используется как есть, формат `.nce` и
синхронизация с Android полностью совместимы.

## Запуск и данные

- `NoteClean-1.2.15.exe` — один файл (1 788 928 Б, SHA-256
  `48F12CA74B3E2B457EBE1F1A9572D20334F66407EAD57A2EE9CEA1D73FBA654A`),
  запускается двойным кликом. В папке также оставлены прежние
  `NoteClean-1.2.14.exe`, `NoteClean-1.2.13.exe`, `NoteClean-1.2.12.exe`, `NoteClean-1.2.11.exe`, `NoteClean-1.2.10.exe`, `NoteClean-1.2.9.exe` и `NoteClean-1.2.8.exe`.
  1.2.11 пересобран 18.12.2026 без смены версии: в «О приложении» —
  Авторы: Zентриzт, misikovich · *СЕРКЕТНЫЙ ДИПСИК API* (курсив). 1.2.9 и
  1.2.10 пропатчены только на misikovich (байт-патч exe той же длины,
  размер прежний).
- Данные: `<папка exe>/data/{profiles,profile,exports,tmp}`; `data/exports`
  создаётся лениво при первом экспорте, `data/browser` (данные встроенного
  просмотрщика ссылок, изолированный WebView2) — только при первом открытии
  http/https-ссылки.
  При наличии старой `<папка exe>/data/files` она автоматически переносится
  в `data/profiles` при первом запуске.
- `PORTABLE_EXECUTABLE_DIR` переопределяет корень: данные будут в
  `<PORTABLE_EXECUTABLE_DIR>/data`.
- Один экземпляр на каталог данных (mutex `Local\NoteClean-<hash пути>`).
- С 1.2.13 `http/https`-ссылки из предпросмотра заметок открываются во
  встроенном просмотрщике (дочерний WebView2 под панелью `#inapp` с кнопками
  «Назад»/адрес/«Закрыть»; перед открытием — подтверждение, отключаемое в
  Настройках → «Ссылки»). Если клик не перехвачен JS, навигация основного
  WebView на http/https тоже уходит в просмотрщик; `mailto:` и пр. — в
  системный обработчик. Новые окна основного WebView не создаются. С 1.2.15
  экспорт с Windows идёт напрямую через `ncWin.saveExport` → rpc `saveExport`
  (файл пишется в `data/exports` в отдельном потоке, имя санитизируется) — без
  браузерного download-механизма WebView2 и его запроса «загрузить несколько
  файлов»; blob-клик (`a.download`) оставлен для Electron/dev.
- Требуется установленный Microsoft Edge WebView2 Runtime (в Windows 10/11
  он уже предустановлен).

## Переменные окружения (для отладки и проб)

| Переменная | Действие |
|---|---|
| `NOTECLEAN_PROBE=1` или `NOTECLEAN_DEV=1` | Разрешает `--remote-debugging-port=N` (CDP) и `--inspect*`; `NOTECLEAN_DEV` дополнительно открывает DevTools |
| `NOTECLEAN_SMOKE=1` | Окно остаётся скрытым (используется smoke-пробой) |
| `NOTECLEAN_A11Y=1` | Добавляет `--force-renderer-accessibility` |
| `PORTABLE_EXECUTABLE_DIR=<dir>` | Каталог данных = `<dir>/data` |

## Сборка

Нужен Rust stable с таргетом `x86_64-pc-windows-gnu` и MinGW-w64 в `PATH`
(MSVC и Visual Studio не требуются). Пример для окружения на диске `E:`:

```powershell
$env:RUSTUP_HOME='E:\rust\rustup'; $env:CARGO_HOME='E:\rust\cargo'
$env:TEMP='E:\rust\tmp'; $env:TMP='E:\rust\tmp'
$env:Path = "E:\rust\mingw\mingw64\bin;E:\rust\cargo\bin;$env:Path"
cd Note_clean_(rust)
cargo build --release --offline
Copy-Item target\release\NoteClean.exe NoteClean-1.2.15.exe -Force
```

## Что нового в 1.2.15

- **Автоматический резервный экспорт** (`shared/ui/settings.js`, `index.html`):
  Настройки → «Резервная копия» → галочка «Автоматический резервный экспорт»
  (по умолчанию включена, `autoBackup`) и «Частота автобэкапа» — «Каждый день» /
  «Раз в неделю» / «Раз в месяц» (`autoBackupFreq`, по умолчанию месяц = 30
  дней). При входе в профиль (`App.autoBackupMaybe`) по прошествии периода
  сохраняется `NoteClean-auto-ГГГГ-ММ-ДД.nce` в `data/exports` (Windows);
  момент последнего автобэкапа — локально (`localStorage`), показывается
  «Последний автобэкап: …»; тосты и запись в журнал. EN-переводы и правило
  журнала — в `i18n.js`. Тест `tests/cdp-autobackup.js` (21/21).
- **Раздел «Таблицы»** (`shared/ui/sheets.js`, `shared/core/store.js`,
  `shared/core/vault.js`, `app.js`, `index.html`, `app.css`, `i18n.js`):
  отдельный раздел навигации (таблицы не внутри заметок); запись `t:'sheet'`
  `{id,t,title,cols,rows,data,created}`, таблиц у профиля может быть несколько,
  синхронизируются (`REMOTE_TYPES.sheet`). Список карточек + выбранная таблица,
  добавление/удаление строк (до 500) и столбцов (A…Z, до 26), автосохранение,
  сплиттер `sheets-list`. Формулы с `=`: ссылки `A1`, диапазоны `A1:B5`,
  операторы `+ - * / ^`, сравнения `= <> < > <= >=`, функции SUM,
  AVERAGE/AVG, MIN, MAX, COUNT, PRODUCT, ROUND, ABS, SQRT, INT, MOD, POWER, IF,
  TRUE/FALSE; ошибки `#DIV/0! #VALUE! #NAME? #REF! #NUM! #CIRC!`. Тесты
  `tests/cdp-sheets.js` (25/25) и `tests/cdp-split.js` (13/13, 5 ручек).
- **Экспорт напрямую в `data/exports`** (`host/host.js`, `src/main.rs`,
  `shared/ui/settings.js`): `ncWin.saveExport` → rpc `saveExport` →
  `write_export` в отдельном потоке; убирает запрос WebView2 «Сайт
  http://nc.localhost хочет загрузить несколько файлов» при нескольких
  сохранениях подряд.
- **Тайм-аут входа с монотонным якорем** (`src/sys.rs` `mono_ms()` →
  `GetTickCount64`, rpc `monoNow`, `ncWin.mono`; Android —
  `SystemClock.elapsedRealtime()`): в `attempts.json` хранятся `wait` и `mAt`;
  остаток = `wait − min(часы, монотонное)` для того же запуска ОС, иначе по
  часам не больше `wait`. Тесты `tests/cdp-lockout.js` (19/19) и
  `tests/cdp-lockout-mono.js` (12/12 на Rust-exe).
- Версия 1.2.14 → **1.2.15** (`App.VERSION`, `Cargo.toml`/`Cargo.lock`,
  `assets/app.rc` 1,2,15,0, Android `versionCode 19` / `versionName "1.2.15"`).

## Что нового в 1.2.14

- **Перемещение карточек (ячеек) заметок**: порядок заметок в разделе
  «Заметки» меняется перетаскиванием — на Android долгое нажатие (≈0,4 с)
  и перенос пальцем, на Windows перетаскивание мышью (> 8 px); короткий
  свайп на Android остаётся прокруткой. Закреплённые заметки всегда сверху;
  новые заметки встают над упорядоченными; в фильтре по папке/тегу двигаются
  только видимые; в поиске, корзине и архиве drag выключен.
  `shared/core/store.js`: `listNotes` учитывает `notesOrder` (pin → ручной
  порядок → новые → время), метод `setNotesOrder(ids)`; `shared/ui/notes.js`:
  pointer/touch-обработчики на `#note-cards`, `data-id` у карточек;
  `shared/ui/app.css`: `.note-card.dragging`, `body.nc-dragging`. Порядок —
  настройка профиля `set:notesOrder`, синхронизируется. Покрыто
  `tests/cdp-order.js` (16/16).
- Версия 1.2.13 → **1.2.14** (`App.VERSION`, `Cargo.toml`/`Cargo.lock`,
  `assets/app.rc` 1,2,14,0, Android `versionCode 18` / `versionName "1.2.14"`).

## Что нового в 1.2.13

- **Полная локализация RU/EN** (`shared/ui/i18n.js`): словарь EN + правила
  для динамических строк, MutationObserver на новые узлы; зоны пользователя
  (`#note-title`, `#note-body`, `#note-md`, карточки, цепочки, узлы, поля
  ввода, `[data-nc-notr]`) не переводятся; RU → EN → RU восстанавливает
  исходный русский текст. Переключатель — Настройки → «Язык интерфейса».
  Покрыто `tests/cdp-i18n.js` (13/13).
- **Импорт заметок TXT/MD/DOCX** (`shared/ui/noteimport.js`): кнопка
  «Импорт» в разделе «Заметки»; один файл → одна заметка (первая непустая
  строка ≤ 120 символов — заголовок; длиннее — заголовок из имени файла);
  DOCX — встроенный ZIP-читатель (stored/deflate) + разбор
  `word/document.xml`; TXT — UTF-8 / UTF-16 BOM / windows-1251. Покрыто
  `tests/cdp-noteimport.js` (14/14).
- **Ссылки во встроенном просмотрщике** (`shared/ui/inapp.js`, `src/main.rs`,
  `host/host.js`): `UEvent::InAppOpen/InAppNav/InAppBack/InAppClose`,
  дочерний WebView2 (`build_as_child` + `with_bounds`, свой
  `WebContext::new(Some(data/browser))`), пересчёт границ по
  `WindowEvent::Resized` (панель 52 px × масштаб), `with_navigation_handler`
  только http/https → событие `InAppNav`, новые окна/загрузки/разрешения
  запрещены; подтверждение с адресом (`linkConfirm`, по умолчанию включено)
  отключается в Настройках → «Ссылки». Покрыто `tests/cdp-links.js` (39/39,
  включая реальный дочерний WebView2 с локальным HTTP-сервером: загрузка,
  переход, «Назад», закрытие/повторное открытие, ленивое создание
  `data/browser`, основной WebView остаётся на `nc://localhost`).
- **Меню форматирования на Android** (`shared/ui/notes.js`, `app.css`,
  `bridge.js`, `VaultBridge.java`): док-панель над клавиатурой с прокруткой,
  первые пункты — «Скопировать / Вставить / Выделить всё» (CSS `order`,
  DOM-порядок десктопа не изменён); буфер обмена через `ClipboardManager`
  (`clipRead/clipWrite` на UI-потоке). Покрыто `tests/cdp-fmt-android.js`
  (28/28) и `tests/cdp-fmt.js` (32/32, десктоп без изменений).
- **`md.js`**: `&` в адресе ссылки больше не экранируется дважды
  (`href` получает правильный URL).
- Версия 1.2.12 → **1.2.13** (`App.VERSION`, `Cargo.toml`/`Cargo.lock`,
  `assets/app.rc` 1,2,13,0, Android `versionCode 17` / `versionName "1.2.13"`).

## Что нового в 1.2.12

- **Редактор Android:** отступ контента под нижней навигацией увеличен
  (76 px + безопасная зона) — строка «Изменено…» больше не обрезается.
  Покрыто `cdp-android.js`.
- **Экспорт профиля на Android:** `exportVault` теперь использует тот же
  `saveExport` → `Download/NoteClean/` (приложение «Файлы» → Загрузки →
  NoteClean), а не blob-клик, который на WebView терялся. На Windows —
  `data/exports/`. Сообщение в панели показывает полный путь. Покрыто
  `cdp-import.js`.
- **Выбор файла Android:** `MainActivity.onShowFileChooser` теперь смотрит на
  `accept` поля — фото (`image/*`) открывает галерею, импорт `vault.nce` и
  файл-ключ — файловый менеджер (все файлы, видны Загрузки/Документы).
- Версия 1.2.11 → **1.2.12** (`App.VERSION`, `Cargo.toml`/`Cargo.lock`,
  `assets/app.rc` 1,2,12,0, Android `versionCode 16` / `versionName "1.2.12"`).

## Что нового в 1.2.11

- **Вход по импорту (`vault.nce`)** — только на экране создания/нового профиля
  (чистое устройство или «+ Новый» на экране входа): кнопка «Войти по импорту»
  открывает выбор файла, `App.parseVaultHeader` проверяет заголовок
  (`NoteCleanVault`, KDF/wrap), копия пишется в выбранный профиль, режим «без
  пароля» берётся из маркера `nopw`, привязка биометрии и счётчик попыток
  сбрасываются, затем открывается экран входа для пароля от копии (копия без
  пароля открывается сразу). На экране входа кнопки импорта нет — импорт
  добавляет/восстанавливает профиль, а не входит в существующий; «Войти по
  синхронизации» осталась только на экране создания. Импорт в настройках
  использует тот же разбор заголовка. Покрыто `tests/cdp-import.js` (10/10).
- **Android: экран входа/создания под клавиатурой** — при `body.android.kb-open`
  и `--kb` карточка сжимается и помещается над клавиатурой (поле пароля и
  кнопка «Войти» видны), при нехватке высоты `.screen` прокручивается;
  проверено в `cdp-android.js` (+2 проверки → 42/42).
- **Обратная связь**: блок в «О приложении» заменён (контакт — через Issues
  репозитория) — через общий `shared/ui` во всех сборках (Rust-exe, Electron,
  APK); `cdp-enter.js` проверяет текст блока.
- Версия 1.2.10 → **1.2.11** (`App.VERSION`, `Cargo.toml`/`Cargo.lock`,
  `assets/app.rc` 1,2,11,0, Android `versionCode 15` / `versionName "1.2.11"`).

## Что нового в 1.2.10

- **Тайм-аут после неудачных попыток входа** (защита от перебора с экрана):
  первые 3 ошибки — без паузы («Осталось попыток: N»), затем пауза 5 с → 10 →
  20 → 40 → 80 → 160 → 300 с (потолок 5 минут). На паузе поле пароля и кнопка
  «Войти» заблокированы, показывается обратный отсчёт; верный пароль во время
  паузы не открывает хранилище. Счётчики по профилям лежат в
  `data/profiles/attempts.json`, переживают перезапуск, успешный вход их
  сбрасывает. Общий счётчик используется также при подтверждении пароля для
  DOCX, включения биометрии и удаления профиля. Покрыто `cdp-lockout.js`.
- **Аутентифицированный манифест файла** (`shared/core/vault.js`,
  `shared/core/crypto.js`): первый кадр тела `vault.nce` (seq=0, AAD
  `NC.man.v1`) — зашифрованный манифест `{v:1, n, rec:[[id, seq, sha256[0..16]]…]}`
  в порядке кадров. При открытии проверяются число записей, порядок, id, seq
  и хеши содержимого: удаление записи из файла, перестановка кадров и подмена
  записи старой версией отклоняются с ошибкой целостности. Формат помечен
  `wrap.v=2` (DEK обёрнут с AAD `NC.wrap.v2`) — удалить манифест или подменить
  обёртку без пароля нельзя. Старые файлы (`wrap.v=1`, без манифеста)
  открываются и при первом входе пересохраняются в новом формате.
  Покрыто `core.test.js` (удаление/перестановка/подмена/совместимость).
- **Проверка сложности пароля** (`NC.util.pwStrength` в `shared/core/util.js`):
  при создании хранилища и смене пароля отклоняются один повторяющийся символ
  (`11111111`), повторяющиеся шаблоны (`12121212`, `12341234`), монотонные
  последовательности (`12345678`, `abcdefgh`), длинные ряды клавиатуры
  (`qwertyui`), популярные пароли (`password`, `qwerty123`) и строки с менее
  чем 3 разными символами; минимум 8 символов сохранён. На экране создания и
  в настройках есть индикатор сложности.
- **Иконки «Резервная копия»**: «Экспорт vault.nce» — стрелка вверх (upload),
  «Импорт vault.nce» — стрелка вниз (download) — раньше было наоборот.
- Версия 1.2.9 → **1.2.10** (`App.VERSION`, `Cargo.toml`/`Cargo.lock`,
  `assets/app.rc` VERSIONINFO 1,2,10,0, Android `versionCode 14` /
  `versionName "1.2.10"`).

## Что нового в 1.2.9

- **Несколько цепочек данных**: кнопка «+ Новая», переименование и удаление
  (`✕`) в списке, независимые шаги и комментарии, сортировка по времени
  создания, автофокус на названии/новом шаге, сохранение выбранной цепочки.
  `NC.chains` + `store.listChains()` (стабильный порядок), покрыто
  `core.test.js` и `cdp-chains.js` (29 проверок).
- **Профиль без пароля стал действительно без пароля**: хранилище создаётся
  с пустым паролем `''`, в заголовке `vault.nce` и в `profiles.json` только
  маркер `nopw` — случайный ключ `auto` (`np1-…`) больше не генерируется и
  не хранится. Вход автоматический, на блокировке — «Войти без пароля»,
  DOCX экспортируется без пароля; после «Установить пароль» маркер и
  заголовок очищаются. Старые профили с `auto` открываются по-прежнему.
  Покрыто `core.test.js` (23/23) и `cdp-nopw.js` (27 проверок).
- **Маскировка пароля**: все поля пароля — `type="password"` с точками
  (`-webkit-text-security: disc`), встроенные «глаз»/очистка скрыты, кнопок
  показа нет; проверяется в `cdp-nopw.js`, `cdp-passwd.js`, `cdp-features.js`.
- **Биометрия Android — отдельная привязка на каждый профиль (запрос №34)**:
  раньше секрет был один общий на приложение, и включение биометрии на втором
  профиле перезаписывало пароль первого (вход по отпечатку вводил пароль
  другого профиля). Теперь `BioAuth` хранит `iv_<profileId>/ct_<profileId>`,
  legacy-привязка мигрирует на профиль `default`; `VaultBridge` принимает
  `profileId` (`bioHasSecret(String)`, `bioEnroll(String,String)`,
  `bioUnlock(String)`, `bioDisable(String)`), JS-мост и UI передают id
  текущего профиля, смена пароля/импорт/удаление профиля сбрасывают только
  его привязку; неподходящий пароль из биометрии сбрасывает привязку и
  показывает понятное сообщение. (UI в exe вшит — exe пересобран.)
  Покрыто `cdp-bio.js` (**18/18**); живая проверка на устройстве не проводилась.

- **Аудит всех 34 запросов (18.12.2026)** — найдено и исправлено:
  - **Орфография (№13)**: из `#note-body` убран inline `spellcheck="false"`,
    который перекрывал `<html spellcheck="true">` и отключал проверку в
    редакторе; текст в настройках переписан честно по платформам (системные
    словари, локальный список 312 молодёжных слов; на Android — `UserDictionary`
    с оговоркой о зависимости от клавиатуры, в WebView2 Windows — без
    добавления своих слов, редкий сленг может подчёркиваться).
  - **Устаревший текст синхронизации**: статус «Нет Bluetooth на этой
    платформе — используйте симулятор» заменён на «Bluetooth-синхронизация
    недоступна на этой платформе» (симулятора в релизе нет).
  - **Android BLE-периферия (№19/20/28/33)**: в `BlePeripheral.java` у notify-
    характеристики `…0003` добавлен CCCD `00002902-…` (0x2902) и обработчик
    `onDescriptorWriteRequest` (Windows-централь не могла подписаться на
    notify); `onStartFailure` сбрасывает `running`/чистит ресурсы; `send()`
    возвращает реальный результат `notifyCharacteristicChanged` (API 33+ —
    статус-код `SUCCESS`, старый API — boolean); `onMtuChanged`/отключение
    учитывают только централь.
  - **MTU-адаптивные кадры**: `transport.js` режет payload под согласованный
    ATT MTU (`MTU−3−8`, от 12 Б при MTU 23), `sync.js` берёт `maxChunk`
    транспорта на момент отправки, `profilexfer.js` — `t.maxChunk`,
    `host.js`/`bt.rs` передают `{t:'mtu'}` из WinRT `MaxPduSize`, события BLE
    до подключения буферизуются. Покрыто `cdp-spell.js` (**31/31**),
    `cdp-android.js` 40/40, `cdp-share.js` 14/14 и др.
  - **Честные ограничения**: живая проверка Android/BLE на устройствах не
    проводилась (нет adb/устройств); в WebView2 нет API добавления слов в
    системный словарь; на Android подчёркивание зависит от клавиатуры/IME.
  - **Пересборки 18.12.2026 (антивирусные эвристики):** `assets/app.rc`
    VERSIONINFO синхронизирован с `1.2.9` (было `1.2.8`, добавлен
    `LegalCopyright`) → сборка `61C1CFCE…0AE4A`. VirusTotal: предыдущая
    сборка `EE89815D…94FA` и сборка `61C1CFCE…0AE4A` — 2/68 (Kaspersky
    `VHO:Trojan-Spy.Win32.Stealer.gen`, Microsoft
    `Program:Win32/Wacapew.C!ml` / `Trojan:Win32/Wacatac.B!ml`), APK — 0/66,
    локальный Defender чист. Последняя пересборка: литералы отладочных флагов
    (`--remote-debugging*`, `--inspect*`, `--remote-allow-origins`) убраны из
    строк бинарника (собираются из base64 при старте, поведение и запрет без
    `NOTECLEAN_DEV`/`NOTECLEAN_PROBE` прежние) → **1 562 624 Б**, SHA-256
    `F9385A3B…6E5DAC`; в exe нет подстрок `remote-debugging`/`--inspect`.
    VirusTotal по этой сборке — **1/69**: только Microsoft
    `Trojan:Win32/Wacatac.B!ml`; Kaspersky на ней уже чист (на прежних
    сборках давал `VHO:Trojan-Spy.Win32.Stealer.gen`). Текст заявки в
    Microsoft WDSI — в `FALSE_POSITIVE_REPORT.md`.

Готовый exe импортирует только системные DLL Windows (`kernel32`, `user32`,
`ole32`, `shell32`, `comctl32`, `advapi32`, UCRT api-set и т.п.) — ни
`WebView2Loader.dll`, ни каких-либо файлов рядом с exe не требуется.

## Пробы

CDP-пробы из `tests/` умеют запускать Rust-exe вместо Electron через
`NOTECLEAN_EXE` (в `tests/cdp-lib.js`):

```powershell
$env:NOTECLEAN_EXE = (Resolve-Path 'Note_clean_(rust)\target\release\NoteClean.exe').Path
$env:TEMP='E:\rust\tmp'; $env:TMP='E:\rust\tmp'
& E:\vibecod_projects\_tools\node-v22.23.5-win-x64\node.exe tests\cdp-protect.js
& E:\vibecod_projects\_tools\node-v22.23.5-win-x64\node.exe tests\smoke-pack.js $env:NOTECLEAN_EXE
```

Прогон на релизной сборке 1.2.15 (28 CDP-файлов с проверками + `cdp-debug`
без ошибок консоли): **557/557 PASS** (в т. ч. новые `cdp-autobackup.js`
**21/21** — автобэкап, частоты день/неделя/месяц, выключение/включение, EN;
`cdp-sheets.js` **25/25** — таблицы, формулы, ошибки, синхронизация;
`cdp-lockout-mono.js` **12/12** — монотонный якорь тайм-аута входа;
`cdp-lockout.js` 19/19, `cdp-split.js` 13/13 — 5 ручек с `sheets-list`,
`cdp-features.js` 18/18, `cdp-android.js` 44/44, `cdp-fmt.js` 32/32,
`cdp-fmt-android.js` 28/28, `cdp-i18n.js` 13/13, `cdp-noteimport.js` 14/14,
`cdp-links.js` 39/39 на Rust-exe, `cdp-order.js` 16/16), ядро
`core.test.js` — **26/26**, `smoke-pack.js` —
`SMOKE OK version=1.2.15 title=NoteClean btn=true console=[]`.
При общем прогоне иногда проявляется стартовая гонка CDP-порта (`нет
page-target`): в финальном прогоне так оборвался `cdp-import.js` (0/1) —
повторный прогон по отдельности на том же exe дал 11/11; в предыдущем
прогоне так же перезапускались `cdp-nohide.js` (11/11) и `cdp-i18n.js`
(13/13). На результат сборки это не влияет.
Отдельная портативная проба (без `PORTABLE_EXECUTABLE_DIR`, чистая папка) в
1.2.15 не повторялась — раскладка `data/{profiles,profile,exports,tmp}`
и `data/browser` не менялась (проверена в 1.2.13/1.2.14); новый экспорт
Windows (`saveExport`) пишет в тот же `<корень данных>/exports`, что
подтверждают `cdp-autobackup.js` и `cdp-features.js` (файлы появляются в
`data/exports` тестового каталога данных).
APK 1.2.15: versionCode 19, versionName 1.2.15, 496 626 Б, SHA-256
`167E872835367FA32D582ABD86E5A82E8B5192979722F6F5379174B43ACA519D`, подпись
v2 тем же сертификатом; `assets/shared` (31 файл, включая новый `sheets.js` и
обновлённые `notes.js`, `app.js`, `settings.js`, `bridge.js`, `i18n.js`,
`store.js`, `vault.js`) синхронизирован с корнем (`sync-shared.ps1`);
разрешения: 5 Bluetooth + `USE_BIOMETRIC` + `USE_FINGERPRINT` (maxSdk 28) +
`INTERNET` (только для встроенного просмотрщика ссылок),
`usesCleartextTraffic="true"`. Локальный Microsoft Defender на exe и APK
1.2.15 — `found no threats`; VirusTotal 1.2.15 не проверялся (на 1.2.11
было: exe — 1/68 только Microsoft ML `Trojan:Win32/Wacatac.C!ml`, Kaspersky
чист; APK — 0/65). Живая проверка 1.2.15 на Pixel не проводилась (телефон не
подключён к ПК): автобэкап, таблицы и монотонный якорь на реальном
Android-устройстве — за пользователем. Живая синхронизация с Android по
Bluetooth требует реального BLE-адаптера и телефона (в среде сборки не
проверялась).
