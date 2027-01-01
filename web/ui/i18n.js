/* NoteClean UI — i18n.js: выбор RU/ENG
 *
 * Полная локализация интерфейса: словарь точных строк + правила для
 * строк, собранных из частей (тосты, журнал, ошибки, счётчики).
 * Движок обходит текстовые узлы и атрибуты placeholder/title/aria-label/
 * data-short, запоминает исходный русский текст и возвращает его при
 * переключении обратно. Пользовательский контент (заметки, названия
 * папок/тегов/узлов/цепочек, профили) не переводится: он помечен
 * атрибутом data-nc-notr или находится в контейнерах из SKIP_TEXT.
 *
 * Динамические обновления (журнал, статусы, тосты, модалки) переводятся
 * MutationObserver'ом; повторный проход не зацикливается: движок помнит,
 * что именно он записал в узел, и отличает свою запись от нового текста
 * приложения. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var I = (NC.i18n = { lang: 'ru' });

  /* ==================== словарь RU → EN ==================== */
  var EN = {
    /* ---------- 2.0 ---------- */
    /* ---------- 2.1: start screen and shorter copy ---------- */
    'Копия сохраняется при входе, не чаще выбранного.': 'A copy is saved when you sign in, at most this often.',
    'Заметки, которые не покидают устройство': 'Notes that never leave your device',
    'Начать': 'Get started',
    'Восстановить из копии': 'Restore from backup',
    'Перенести с устройства': 'Transfer from a device',
    'Придумайте пароль': 'Create a password',
    'Он шифрует заметки. Восстановить его нельзя.': 'It encrypts your notes. It can’t be recovered.',
    'Выбрать файл-ключ': 'Choose key file',
    'Параметры': 'Options',
    'Файл-ключ как второй фактор': 'Key file as a second factor',
    'Без пароля': 'No password',
    'Заметки откроет любой, у кого есть доступ к файлам приложения. Пароль можно задать позже.': 'Anyone with access to the app’s files can open your notes. You can set a password later.',
    'Заметок пока нет': 'No notes yet',
    'Таблиц пока нет': 'No tables yet',
    'Формулы как в Excel: =SUM(A1:A5)': 'Formulas work like Excel: =SUM(A1:A5)',
    'Только по кнопке. При первом сопряжении сверьте код на обоих устройствах.': 'Only when you press the button. On first pairing, compare the code on both devices.',
    'Пока нет': 'None yet',
    'Зашифрованное хранилище уходит на другое устройство. Пароль не передаётся.': 'Sends the encrypted vault to another device. The password is not sent.',
    'Файл-ключ (второй фактор)': 'Key file (second factor)',
    'На Android — и после сворачивания приложения.': 'On Android, also after the app is minimised.',
    'Только типы действий и время, без текста заметок.': 'Only action types and times, never note text.',
    'Копия зашифрована и открывается только вашим паролем.': 'The backup is encrypted and opens only with your password.',
    'Без сети и телеметрии. AES-256-GCM, ключ из пароля через Argon2id.': 'No network, no telemetry. AES-256-GCM with a key derived from the password via Argon2id.',
    '». Убрать из списка — приложение забудет профиль и не будет спрашивать пароль; файлы останутся на диске.':
      '”. Remove from list — the app forgets the profile and will not ask for its password; its files stay on disk.',
    'Ещё раз': 'Repeat',
    'Поиск': 'Search',
    'Импорт заметок': 'Import notes',
    'Найти узел': 'Find a node',
    'Горячие клавиши': 'Keyboard shortcuts',
    'Новый профиль…': 'New profile…',
    'Отдельное хранилище со своим паролем.': 'A separate vault with its own password.',
    'Профиль без пароля. Задайте пароль, чтобы включить защиту.': 'This profile has no password. Set one to turn on protection.',
    'Вход по паролю и файлу-ключу.': 'Sign-in needs the password and the key file.',
    'Сохраняется в Download/NoteClean.': 'Saved to Download/NoteClean.',
    'Сохраняется в data/exports рядом с exe.': 'Saved to data/exports next to the exe.',
    'У профиля нет пароля — копию можно открыть без него.': 'The profile has no password, so the backup opens without one.',
    'Сохраняются в Download/NoteClean': 'Saved to Download/NoteClean',
    'Сохраняются в data/exports': 'Saved to data/exports',
    'Столбец': 'Column',
    'Строка': 'Row',
    'Создать таблицу': 'Create table',
    'Новый': 'New',
    'Устройство не выбрано. Включите синхронизацию на телефоне и повторите — или нажмите «Показать все Bluetooth-устройства».':
      'No device selected. Enable sync on the phone and try again — or press “Show all Bluetooth devices”.',
    'Телефон не ответил на запрос служб Bluetooth. Включите синхронизацию на телефоне заново и повторите.':
      'The phone did not answer the Bluetooth service request. Start sync on the phone again and retry.',
    'Bluetooth-связь с телефоном сорвалась. Включите Bluetooth на компьютере и синхронизацию на телефоне заново, затем повторите.':
      'The Bluetooth connection to the phone broke down. Turn Bluetooth off and on on the computer, start sync on the phone again and retry.',
    'Это устройство не поддерживает NoteClean — выберите NoteClean в списке':
      'This device does not support NoteClean — choose NoteClean in the list',
    'Устройство не выбрано. Включите «Передать профиль» на телефоне и повторите поиск — или нажмите «Показать все устройства».':
      'No device selected. Enable “Transfer profile” on the phone and search again — or press “Show all devices”.',
    'Устройство NoteClean не найдено. Проверьте, что на телефоне открыт раздел «Синхронизация» и нажата кнопка «Передать профиль».':
      'No NoteClean device found. Check that the “Sync” section is open on the phone and the “Transfer profile” button is pressed.',
    'На нём откройте Настройки → Синхронизация → «Передать профиль». После этого нажмите «Найти устройство».':
      'On it, open Settings → Sync → “Transfer profile”. Then press “Find device”.',
    'Данные будут перешифрованы новым ключом. Старый пароль перестанет работать сразу. Заметки, паутины, таблицы и журнал сохранятся.':
      'Data will be re-encrypted with a new key. The old password will stop working immediately. Notes, webs, tables and the log are kept.',
    'Файл копии сохраняет шифрование, но пароль у профиля не задан — копию можно открыть без пароля. Импорт заменит текущее хранилище. На Android сохраняется в Download/NoteClean (приложение «Файлы» → Загрузки → NoteClean), на Windows — в data/exports рядом с exe.':
      'The backup keeps encryption, but the profile has no password — the backup can be opened without one. Import will replace the current vault. On Android it is saved to Download/NoteClean (Files app → Downloads → NoteClean); on Windows — to data/exports next to the exe.',
    'Файл копии сохраняет шифрование, но пароль у профиля не задан — копию можно открыть без пароля. Импорт заменит текущее хранилище. На Windows сохраняется в data/exports рядом с exe.':
      'The backup keeps encryption, but the profile has no password — the backup can be opened without one. Import will replace the current vault. On Windows it is saved to data/exports next to the exe.',
    'Файл копии полностью зашифрован — открывается только вашим паролем. На Windows сохраняется в data/exports рядом с exe.':
      'The backup file is fully encrypted — it opens only with your password. On Windows it is saved to data/exports next to the exe.',
    'Введите текущий пароль и дважды новый. Данные перешифровываются новым ключом (AES-256-GCM, ключ из пароля через Argon2id) — старый пароль перестанет работать. Заметки, паутины, таблицы и журнал сохранятся.':
      'Enter the current password and the new one twice. Data is re-encrypted with a new key (AES-256-GCM, key derived from the password via Argon2id) — the old password will stop working. Notes, webs, tables and the log are kept.',
    'Отпечаток/лицо разблокирует профиль без ввода пароля. Пароль хранится в зашифрованном виде в Android Keystore и защищён биометрией устройства.':
      'A fingerprint/face unlocks the profile without entering the password. The password is stored encrypted in the Android Keystore and protected by the device biometrics.',
    'По умолчанию запрещены: содержимое нельзя снять скриншотом и увидеть в списке недавних приложений. Включите, чтобы показать, как работает приложение.':
      'Disabled by default: the content cannot be captured in a screenshot or seen in the recent apps list. Enable it to show how the app works.',
    'Только типы действий и время — без текста заметок. Хранится в профиле, синхронизируется и шифруется вместе с ним.':
      'Action types and time only — no note text. Stored in the profile, synced and encrypted with it.',
    'Войти по синхронизации': 'Sign in via sync',
    'Профиль уже есть на другом устройстве? Его можно передать по Bluetooth': 'Already have a profile on another device? Transfer it over Bluetooth',
    'Есть резервная копия vault.nce? Хранилище восстановится из неё': 'Have a vault.nce backup? Restore the vault from it',
    'AES-256-GCM, ключ из пароля через Argon2id. Без сети и телеметрии': 'AES-256-GCM, key derived with Argon2id. No network, no telemetry',
    'NoteClean работает без сети и не собирает телеметрию. Шифрование AES-256-GCM, ключ из пароля — Argon2id (64 МиБ, t=3), при нехватке памяти — PBKDF2-SHA512 (600 000 итераций). Синхронизация только вручную, по Bluetooth LE; первое сопряжение подтверждается 8-символьным кодом.': 'NoteClean works offline and collects no telemetry. Encryption is AES-256-GCM; the key is derived from your password with Argon2id (64 MiB, t=3), or PBKDF2-SHA512 (600,000 iterations) when memory is short. Sync is manual only, over Bluetooth LE; the first pairing is confirmed with an 8-character code.',
    'Новая': 'New',
    'Здесь пока пусто': 'Nothing here yet',
    'Добавьте человека, место или событие и свяжите их нитью': 'Add a person, place or event and tie them together',
    'Первый узел': 'First node',
    'Типы узлов': 'Node types',
    'Паутина: отдельный граф со своими узлами и связями': 'Web: a separate graph with its own nodes and links',
    'Тема': 'Theme',
    'Цвета': 'Colors', 'Из обоев (Material You)': 'From wallpaper (Material You)',
    'Как в системе': 'System',
    'Тёмная': 'Dark',
    'Светлая': 'Light',
    'Ссылки из заметок открываются в системном браузере. Перед открытием показывается адрес ссылки.': 'Links in notes open in your system browser. The address is shown before opening.',
    'Ссылка откроется в браузере:': 'The link will open in your browser:',
    'Обратная связь: через Issues репозитория.': 'Feedback: via the repository’s Issues.',
    'Авторы: Zентриzт, misikovich': 'Authors: Zентриzт, misikovich',
    'Жирный (Ctrl+B)': 'Bold (Ctrl+B)',
    'Курсив (Ctrl+I)': 'Italic (Ctrl+I)',
    'Подчёркнутый (Ctrl+U)': 'Underline (Ctrl+U)',
    'Выделение цветом (==текст==)': 'Highlight (==text==)',
    'Регистр: ПРОПИСНЫЕ ↔ строчные (aA)': 'Case: UPPER ↔ lower (aA)',
    'Ссылка [текст](адрес)': 'Link [text](url)',
    'Блокировка вручную': 'Locked manually',
    'Хранилище заблокировано (бездействие)': 'Vault locked after inactivity',
    'Автоблокировка отключена.': 'Auto-lock is off.',
    'Неверный пароль': 'Wrong password',
    'буфер обмена недоступен': 'clipboard unavailable',
    '/ или Ctrl+F': '/ or Ctrl+F',
    '? или F1': '? or F1',
    'Заметка в корзине': 'Note moved to trash',
    'Заметка в архиве': 'Note archived',
    'Отменить': 'Undo',
    '(зацепка)': '(lead)',
    /* ---------- навигация и общие ---------- */
    'Заметки': 'Notes', 'Паутина': 'Web', 'Цепочки': 'Chains',
    'Синхронизация': 'Sync', 'Настройки': 'Settings', 'Заблокировать': 'Lock',
    'Зам': 'Notes', 'Паут': 'Web', 'Цеп': 'Chains', 'Синхр.': 'Sync',
    'Наст': 'Settings', 'Блок.': 'Lock', 'Блок': 'Lock',
    'Закрыть': 'Close', 'Отмена': 'Cancel', 'Да': 'Yes', 'Нет': 'No',
    'Сохранить': 'Save', 'Создать': 'Create', 'Удалить': 'Delete',
    'Выбрать': 'Select', 'Включить': 'Enable', 'Понятно': 'Got it',
    'Отклонить': 'Reject', 'Повторить поиск': 'Search again',
    'Тяните для изменения ширины': 'Drag to resize',
    'Текущий профиль': 'Current profile',
    'Создать новый профиль (отдельное хранилище)': 'Create a new profile (separate vault)',
    'Импортировать резервную копию vault.nce': 'Import a vault.nce backup',
    'Форматирование': 'Formatting', 'Форматирование текста': 'Text formatting',
    'Жирный': 'Bold', 'Курсив': 'Italic', 'Подчёркнутый': 'Underline',
    'Зачёркнутый': 'Strikethrough', 'Заголовок': 'Heading',
    'Выделение цветом': 'Highlight', 'Регистр (aA)': 'Case (aA)',
    'Ссылка…': 'Link…', 'Очистить форматирование': 'Clear formatting',
    'Вырезать': 'Cut','Скопировать': 'Copy', 'Вставить': 'Paste',
    'Вставить изображение…': 'Insert image…', 'Выделить всё': 'Select all',
    'Добавить в словарь': 'Add to dictionary',
    'Слово добавлено в словарь': 'Word added to dictionary',
    'Не удалось добавить слово в словарь': 'Could not add the word to the dictionary',
    'Изображение': 'Image', 'Открыть изображение': 'Open image',
    'Удалить изображение': 'Remove image', 'Удалено изображение': 'Image removed',
    'Отпустите, чтобы вставить изображение': 'Drop to insert the image',
    'Сюда можно перетащить только изображения': 'Only images can be dropped here',
    'Отпустите, чтобы создать заметку с изображением': 'Drop to create a note with the image',
    'Отпустите, чтобы импортировать заметки': 'Drop to import notes',
    'Отпустите, чтобы импортировать таблицу': 'Drop to import the table',
    'Отпустите, чтобы импортировать хранилище': 'Drop to import the vault',
    'Отпустите, чтобы импортировать данные': 'Drop to import data',
    'Отпустите, чтобы добавить файлы': 'Drop to add files',
    'Отпустите, чтобы вставить ячейки': 'Drop to paste cells',
    'Сюда можно перетащить изображения, TXT, MD или DOCX': 'Images, TXT, MD or DOCX can be dropped here',
    'Сюда можно перетащить таблицы (XLSX, XLS, CSV, TSV) или изображение': 'Spreadsheets (XLSX, XLS, CSV, TSV) or an image can be dropped here',
    'Сюда можно перетащить изображение, vault.nce или .ncdata': 'Images, vault.nce or .ncdata can be dropped here',
    'Создана заметка с изображением': 'Note created with the image',
    'Назад': 'Back', 'Открыть': 'Open',
    /* ---------- ссылки из заметок ---------- */
    'Открыть ссылку?': 'Open link?',
    'Не удалось открыть ссылку': 'Could not open the link',
    'Ж': 'B', 'К': 'I', 'Ч': 'U', 'З': 'S',

    /* ---------- создание / вход ---------- */
    '+ Новый': '+ New',
    'Создайте хранилище. Пароль не покидает устройство. В режиме «без пароля» пароль не задаётся и не хранится — вход без пароля.':
      'Create a vault. The password never leaves the device. In “no password” mode no password is set or stored — sign in without a password.',
    'Без пароля — вход без пароля (менее безопасно)': 'No password — sign in without a password (less secure)',
    'Профиль без пароля: пароль не задаётся и не хранится. Заметки открываются без пароля у любого, у кого есть доступ к папке data/ (включая резервную копию и перенос на другое устройство). DOCX экспортируется без пароля. Пароль можно задать позже в настройках.':
      'Passwordless profile: no password is set or stored. Notes open without a password for anyone with access to the data/ folder (including backups and transfer to another device). DOCX is exported without a password. You can set a password later in settings.',
    'Пароль': 'Password', '(минимум 8 символов)': '(at least 8 characters)',
    'Повторите пароль': 'Repeat password',
    'Дополнительный файл-ключ (второй фактор)': 'Additional key file (second factor)',
    'Файл-ключ': 'Key file',
    'Создать хранилище': 'Create vault',
    'Войти по импорту': 'Sign in by import',
    'Войти': 'Sign in',
    'Войти без пароля': 'Sign in without password',
    'Вход по биометрии': 'Biometric sign-in',
    'Хранилище зашифровано. Автоблокировка — через 1 час бездействия.':
      'The vault is encrypted. Auto-lock — after 1 hour of inactivity.',
    'Хранилище зашифровано. Автоблокировка отключена.': 'The vault is encrypted. Auto-lock is disabled.',
    'Профиль без пароля: ключ хранится рядом с файлом данных — доступ к папке данные/ = доступ к заметкам. Пароль можно задать в настройках.':
      'Passwordless profile: the key is stored next to the data file — access to the data/ folder means access to the notes. You can set a password in settings.',
    'Профиль без пароля: пароль не задан и не требуется; доступ к папке данные/ = доступ к заметкам. Пароль можно задать в настройках.':
      'Passwordless profile: no password is set or required; access to the data/ folder means access to the notes. You can set a password in settings.',

    /* ---------- заметки ---------- */
    'Папки': 'Folders', 'Теги': 'Tags', 'Архив': 'Archive', 'Корзина': 'Trash',
    'Все заметки': 'All notes', 'Без папки': 'No folder',
    /* папки заметок */
    'Папка': 'Folder', 'Название папки': 'Folder name',
    'Новая папка': 'New folder', 'Новая папка…': 'New folder…',
    'Переименовать папку': 'Rename folder', 'Удалить папку': 'Delete folder',
    'Переместить в папку': 'Move to folder',
    'Управление папками': 'Manage folders', 'Папок пока нет': 'No folders yet',
    'Введите название папки.': 'Enter a folder name.',
    'Папка с таким названием уже есть.': 'A folder with this name already exists.',
    'Это название нельзя использовать для папки.': 'This name cannot be used for a folder.',
    'Папка создана': 'Folder created', 'Создана папка': 'Folder created',
    'Папка переименована': 'Folder renamed', 'Папка удалена': 'Folder deleted',
    'Папка заметки изменена': 'Note folder changed',
    'Заметка перемещена в «Без папки»': 'Note moved to “No folder”',
    'Заметки из этой папки останутся — они перейдут в «Без папки».':
      'Notes from this folder will stay in the list — they will move to “No folder”.',
    'Поиск…': 'Search…', '+ Новая': '+ New',
    'Пока пусто. Создайте первую заметку.': 'Empty. Create your first note.',
    'Выберите заметку слева': 'Select a note on the left',
    '← К списку': '← Back to list',
    'Текст заметки. Поддерживается Markdown: # заголовок, **жирный**, `код`, - список.':
      'Note text. Markdown is supported: # heading, **bold**, `code`, - list.',
    'Предпросмотр Markdown': 'Markdown preview',
    'В архив': 'Archive', 'В архив': 'Archive',
    'В корзину': 'Move to trash', 'Закрепить': 'Pin',
    '(без заголовка)': '(untitled)', '(без названия)': '(untitled)',
    'Заметка в архиве — не показывается в общем списке, но сохранена в хранилище.':
      'The note is archived — it is hidden from the main list but kept in the vault.',
    'Вернуть из архива': 'Restore from archive',
    'Заметка возвращена из архива': 'Note restored from archive',
    'Заметка возвращена': 'Note restored',
    'Заметка перемещена из архива в корзину': 'Note moved from archive to trash',
    'Архив заметок': 'Note archive',
    'Заметка в корзине.': 'The note is in the trash.',
    'Восстановить': 'Restore',
    'Заметка восстановлена из корзины': 'Note restored from trash',
    'Удалить навсегда': 'Delete forever',
    'Удалить навсегда?': 'Delete forever?',
    'Запись будет уничтожена безвозвратно.': 'The record will be destroyed permanently.',
    'Заметка удалена навсегда': 'Note deleted forever',
    '· копия при конфликте': '· conflict copy',
    'Не удалось прочитать изображение': 'Could not read the image',
    'Не удалось прочитать файл': 'Could not read the file',
    'Символов:': 'Characters:',
    'Создана заметка': 'Note created',
    'Заметка перемещена в корзину': 'Note moved to trash',
    'Заметка перемещена в архив': 'Note moved to archive',
    'Выделите текст для форматирования': 'Select text to format',
    'Вставка из буфера недоступна': 'Clipboard paste is unavailable',
    'Открыт архив жестом': 'Archive opened by gesture',

    /* ---------- импорт заметок TXT/DOCX ---------- */
    'Импорт': 'Import',
    'Импорт заметок из TXT или DOCX': 'Import notes from TXT or DOCX',
    'Импортирована заметка': 'Note imported',
    'Файл пуст': 'The file is empty',
    'Неподдерживаемый формат файла': 'Unsupported file format',
    'В DOCX нет текста': 'The DOCX contains no text',
    'Не удалось разобрать DOCX': 'Could not parse the DOCX',
    'Не удалось распаковать DOCX': 'Could not unpack the DOCX',
    'Файл не похож на DOCX (нет word/document.xml)': 'The file does not look like a DOCX (no word/document.xml)',
    'Не удалось прочитать текст файла': 'Could not read the file text',
    /* запароленный DOCX (Word «Зашифровать паролем») */
    'Файл Word защищён паролем. Введите пароль, чтобы расшифровать его и импортировать заметку.':
      'The Word file is password-protected. Enter its password to decrypt it and import the note.',
    'Пароль файла Word': 'Word file password',
    'Расшифровываем документ…': 'Decrypting the document…',
    'Неверный пароль файла': 'Wrong file password',
    'Этот тип шифрования Word не поддерживается — пересохраните файл в новом Word или снимите пароль':
      'This Word encryption type is not supported — re-save the file in a newer Word or remove the password',
    'Не удалось расшифровать файл Word': 'Could not decrypt the Word file',
    'Файл защищён паролем — импорт отменён': 'The file is password-protected — import cancelled',

    /* ---------- паутина ---------- */
    'Паутина:': 'Web:',
    'Переименовать паутину': 'Rename web',
    'Удалить паутину': 'Delete web',
    'Найти узел…': 'Find a node…',
    'Новый узел (N)': 'New node (N)',
    'Связь от выбранного узла (L)': 'Connection from the selected node (L)',
    'Вписать целиком (0)': 'Fit to screen (0)',    'Вид паутины: дерево / карта (T)': 'Web view: tree / map (T)',
    'Горячие клавиши (?)': 'Hotkeys (?)',
    'Название': 'Name', 'Тип': 'Type', 'Описание': 'Description',
    'Путь до…': 'Path to…', 'Связи': 'Connections',
    'Новый узел': 'New node', 'Новая связь': 'New connection',
    'Соединить': 'Connect', 'Тип связи': 'Connection type',
    'связан с': 'connected to',
    'Пути нет': 'No path',
    'связь': 'link', 'связи': 'links', 'связей': 'links',
    'Новая связь отсюда': 'New connection from here',
    'Кликните второй узел для связи (Esc — отмена)': 'Click the second node to connect (Esc — cancel)',
    'Новый узел рядом': 'New node nearby',
    'Удалить узел': 'Delete node',
    'Удалить узел?': 'Delete node?',
    'Вместе с ним удалятся все его связи.': 'All its connections will be deleted too.',
    'Новый узел здесь': 'New node here',
    'Вписать целиком': 'Fit to screen',
    'Ничего не найдено': 'Nothing found',
    'Дерево': 'Tree', 'Карта': 'Map',
    'дерево (как в OSINT Framework)': 'tree (like OSINT Framework)',
    'свободная карта с физикой': 'free map with physics',
    'Сначала выберите узел (клик по нему)': 'Select a node first (click it)',
    'Узел сохранён': 'Node saved',
    'Кликните узел-цель для поиска пути (Esc — отмена)': 'Click the target node to find a path (Esc — cancel)',
    'Название паутины': 'Web name',
    'Например: Проект X': 'For example: Project X',
    'У каждой паутины свои узлы и связи — они не смешиваются. Заметки общие для профиля.':
      'Each web has its own nodes and connections — they are not mixed. Notes are shared across the profile.',
    'Новая паутина': 'New web',
    'Паутина переименована': 'Web renamed',
    'Нельзя удалить единственную паутину': 'You cannot delete the only web',
    'Все её узлы и связи будут удалены. Заметки не затрагиваются.':
      'All its nodes and connections will be deleted. Notes are not affected.',
    'Паутина удалена': 'Web deleted',
    'Связей нет': 'No connections',
    'Узел': 'Node', 'Заметка': 'Note', 'Прочее': 'Other',
    'Персона': 'Person', 'Место': 'Place', 'Событие': 'Event', 'Документ': 'Document',
    'Основная': 'Main', 'Основное': 'Main', 'Паутина': 'Web',
    'новый узел в центре': 'new node in the center',
    'переименовать: инспектор, фокус в «Название»': 'rename: inspector, focus on “Name”',
    'открыть выбранный узел': 'open the selected node',
    'удалить выбранный узел (с подтверждением)': 'delete the selected node (with confirmation)',
    'связь от выбранного узла': 'connection from the selected node',
    'вид: дерево ↔ карта': 'view: tree ↔ map',
    'вписать паутину целиком': 'fit the whole web',
    'масштаб': 'zoom', 'сдвиг вида': 'pan the view',
    'поиск узла': 'find a node',
    'отмена режима связи/пути, закрыть меню': 'cancel link/path mode, close the menu',
    'эта подсказка': 'this help',
    'Горячие клавиши паутины': 'Web hotkeys',
    'Открыть узел': 'Open node', 'Удалить связь': 'Delete connection',

    /* ---------- цепочки ---------- */
'зацепка': 'lead',

    /* ---------- синхронизация ---------- */
    'Соединение Bluetooth уже запущено или выполняется поиск устройств': 'Bluetooth is already connecting or scanning',
    'Устройство не отвечает': 'Device is not responding',
    'Синхронизация отменена': 'Sync cancelled',
    'Синхронизировать': 'Sync now',
    'Синхронизация по Bluetooth': 'Bluetooth sync',
    'Только по кнопке — никаких фоновых режимов. Первое сопряжение требует сверки кода на обоих устройствах, дальше — без вопросов.':
      'Button-only — no background modes. The first pairing requires comparing the code on both devices; after that, no questions.',
    'Показать все Bluetooth-устройства': 'Show all Bluetooth devices',
    'Доверенные устройства': 'Trusted devices',
    'Пока нет. Появятся после первого подтверждённого сопряжения.':
      'None yet. They will appear after the first confirmed pairing.',
    'Передать профиль': 'Transfer profile',
    'Отправить зашифрованное хранилище на другое устройство — чтобы войти в этот профиль на новом устройстве. Пароль не передаётся: его вводят на принимающей стороне.':
      'Send the encrypted vault to another device — to sign in to this profile on a new device. The password is not transferred: it is entered on the receiving side.',
    'Устройство': 'Device', 'Забыть': 'Forget',
    'Забыть устройство?': 'Forget device?',
    'При следующей синхронизации потребуется заново сверить код.':
      'The next sync will require comparing the code again.',
    'сопряжение подтверждено': 'pairing confirmed',
    'сопряжение отклонено': 'pairing rejected',
    'Сверьте код на': 'Compare the code on',
    'обоих': 'both',
    'устройствах. Если коды совпадают — подтвердите.': 'devices. If the codes match, confirm.',
    'Устройство:': 'Device:',
    'Подтверждение сопряжения': 'Pairing confirmation',
    'Коды совпали — подтвердить': 'Codes match — confirm',
    'Хранилище заблокировано': 'The vault is locked',
    'Синхронизация…': 'Syncing…',
    'Синхронизация запущена': 'Sync started',
    '--- запуск ---': '--- start ---',
    'Bluetooth-синхронизация недоступна на этой платформе': 'Bluetooth sync is unavailable on this platform',
    'platform=dev: Bluetooth недоступен': 'platform=dev: Bluetooth unavailable',
    'скан всех Bluetooth-устройств…': 'scanning all Bluetooth devices…',
    'скан устройств NoteClean…': 'scanning for NoteClean devices…',
    'рекламируюсь, жду подключения…': 'advertising, waiting for a connection…',
    'Синхронизация не завершилась за 3 минуты': 'Sync did not finish within 3 minutes',
    'Bluetooth недоступен': 'Bluetooth unavailable',
    'Bluetooth недоступен на этой платформе': 'Bluetooth is unavailable on this platform',
    'Bluetooth-мост Android недоступен': 'Android Bluetooth bridge unavailable',
    'Bluetooth: ошибка запуска': 'Bluetooth: start error',
    'Скан доступен только на Windows': 'Scanning is available on Windows only',
    'Роль периферии — на Android': 'Peripheral role is on Android',
    'Web Bluetooth недоступен в этой системе': 'Web Bluetooth is unavailable on this system',
    'поиск среди всех Bluetooth-устройств…': 'searching all Bluetooth devices…',
    'поиск устройств NoteClean…': 'searching for NoteClean devices…',
    'соединение установлено': 'connection established',
    'неизвестная': 'unknown',
    'Соединение закрыто': 'Connection closed',
    'Не удалось отправить BLE-пакет': 'Failed to send the BLE packet',

    /* ---------- передача профиля ---------- */
    'Сначала войдите в профиль': 'Sign in to a profile first',
    'Передача профиля: старт': 'Profile transfer: start',
    'Файл хранилища не найден': 'Vault file not found',
    'Приём отклонён': 'Receiving rejected',
    'Принимающее устройство не подтвердило приём': 'The receiving device did not confirm the transfer',
    'Передача профиля: готово': 'Profile transfer: done',
    'Хранилище уже открыто — приём не нужен': 'The vault is already open — no need to receive',
    'Включите передачу на устройстве с профилем:': 'Enable transfer on the device that has the profile:',
    'Найти устройство': 'Find device',
    'Вход по синхронизации': 'Sign in via sync',
    'Поиск среди всех Bluetooth-устройств…': 'Searching all Bluetooth devices…',
    'Поиск NoteClean…': 'Searching for NoteClean…',
    'Ожидание подключения…': 'Waiting for connection…',
    'Подключено, ждём данные…': 'Connected, waiting for data…',
    'Неизвестный тип передачи': 'Unknown transfer type',
    'Недопустимый размер профиля': 'Invalid profile size',
    'Некорректный ключ профиля': 'Invalid profile key',
    'Некорректный режим профиля': 'Invalid profile mode',
    'профиль': 'profile',
    'Данные без заголовка': 'Data without a header',
    'Размер не совпал': 'Size mismatch',
    'Контрольная сумма не совпала': 'Checksum mismatch',
    'Профиль уже существует — приём отменён': 'The profile already exists — receiving cancelled',
    'Профиль получен. Пароль не нужен — вход без пароля.':
      'Profile received. No password needed — signing in without a password.',
    'Профиль получен. Пароль не задан — вход без пароля.':
      'Profile received. No password set — signing in without a password.',
    'Профиль получен. Введите пароль от него.': 'Profile received. Enter its password.',
    'Профиль получен — вход без пароля': 'Profile received — signing in without a password',
    'Профиль получен — введите пароль': 'Profile received — enter its password',

    /* ---------- настройки: устройство/пароль ---------- */
    'Имя устройства (видно собеседнику при сопряжении)': 'Device name (visible to the peer when pairing)',
    'Смена пароля': 'Change password',
    'Текущий пароль': 'Current password',
    'Текущий файл-ключ': 'Current key file',
    'Новый пароль': 'New password',
    'Повторите новый пароль': 'Repeat new password',
    'Ключ-файл (второй фактор)': 'Key file (second factor)',
    'Оставить как есть': 'Keep as is',
    'Выключить': 'Turn off',
    'Выбрать новый файл': 'Choose a new file',
    'Новый файл-ключ': 'New key file',
    'Сменить пароль': 'Change password',
    'Установить пароль': 'Set password',
    'Сейчас: профиль без пароля. Ключ лежит рядом с хранилищем — задайте пароль ниже, чтобы включить защиту.':
      'Now: passwordless profile. The key is stored next to the vault — set a password below to enable protection.',
    'Сейчас: профиль без пароля — пароль не задан и не хранится; данные открываются без пароля у любого с доступом к папке data/. Задайте пароль ниже, чтобы включить защиту.':
      'Now: passwordless profile — no password is set or stored; anyone with access to the data/ folder can open the data. Set a password below to enable protection.',
    'Сейчас: файл-ключ ВКЛЮЧЁН — для входа нужны и пароль, и файл.':
      'Now: key file is ON — signing in requires both the password and the file.',
    'Сейчас: только пароль. Можно добавить файл-ключ (второй фактор).':
      'Now: password only. You can add a key file (second factor).',
    'Введите текущий пароль.': 'Enter the current password.',
    'Новый пароль — минимум 8 символов.': 'The new password must be at least 8 characters.',
    'Новые пароли не совпадают.': 'The new passwords do not match.',
    'Новый пароль совпадает с текущим — придумайте другой.': 'The new password matches the current one — choose another.',
    'Выберите текущий файл-ключ.': 'Choose the current key file.',
    'Выберите новый файл-ключ.': 'Choose a new key file.',
    'Сменить пароль?': 'Change the password?',
    'Пароль обновлён': 'Password updated',
    '· биометрия отключена — включите её заново': '· biometrics disabled — enable it again',
    'Пароль/файл-ключ обновлены': 'Password/key file updated',
    '; биометрия отключена': '; biometrics disabled',
    'Текущий пароль или файл-ключ неверны.': 'The current password or key file is incorrect.',
    'Введите пароль профиля.': 'Enter the profile password.',
    'Выберите файл-ключ.': 'Choose the key file.',

    /* ---------- настройки: автоблокировка/вид/язык ---------- */
    'Автоблокировка': 'Auto-lock',
    'Блокировать через': 'Lock after',
    '30 секунд': '30 seconds', '1 минуту': '1 minute', '5 минут': '5 minutes',
    '15 минут': '15 minutes', '1 час': '1 hour', 'Никогда': 'Never',
    'Своё значение…': 'Custom…',
    'Своё значение, минут': 'Custom value, minutes',
    'например, 45': 'for example, 45',
    'На Android это же значение применяется после бездействия и после сворачивания приложения.':
      'On Android the same value applies after inactivity and after the app is minimized.',
    'выключена': 'disabled',
    'Введите значение от 1 до 10080 минут (7 дней).': 'Enter a value from 1 to 10080 minutes (7 days).',
    'Внешний вид': 'Appearance',
    'Размер карточек заметок (Android)': 'Note card size (Android)',
    'Мелкие — больше в ряд': 'Small — more per row',
    'Средние': 'Medium',
    'Крупные — удобнее читать': 'Large — easier to read',
    'На Windows карточки идут списком; на телефоне — сеткой.':
      'On Windows cards are a list; on a phone they are a grid.',
    'Язык интерфейса': 'Interface language',
    'Язык': 'Language', 'Русский': 'Russian',
    'Язык: русский': 'Language: Russian', 'Язык: English': 'Language: English',
    'Выбор сохраняется и применяется при следующем запуске. Заметки не переводятся.':
      'The choice is saved and applied on the next launch. Notes are not translated.',
    /* ---------- настройки: ссылки ---------- */
    'Ссылки': 'Links',
    'Спрашивать перед открытием ссылок': 'Ask before opening links',
    'Включено: перед открытием ссылки показывается подтверждение с её адресом.':
      'Enabled: a confirmation with the link address is shown before opening.',
    'Выключено: ссылки открываются сразу, без подтверждения.':
      'Disabled: links open immediately, without confirmation.',
    'Подтверждение ссылок включено': 'Link confirmation enabled',
    'Подтверждение ссылок выключено': 'Link confirmation disabled',
    /* ---------- автобэкап раз в месяц (1.2.15) ---------- */
    'Автоматический резервный экспорт': 'Automatic backup export',
    'Частота автобэкапа': 'Auto backup frequency',
    'Каждый день': 'Every day',
    'Раз в неделю': 'Once a week',
    'Раз в месяц': 'Once a month',
    'Частота автобэкапа изменена': 'Auto backup frequency changed',
    /* ---------- корень сохранения и папка автобэкапа ---------- */
    'Корень папки данных': 'Data folder root',
    'Копия сохраняется в': 'The copy is saved to',
    'Папка автобэкапа': 'Auto backup folder',
    'по умолчанию': 'default',
    'Выбрать папку': 'Choose folder',
    'Папка по умолчанию': 'Default folder',
    'Выберите папку для автобэкапа': 'Choose a folder for auto backups',
    'Папка автобэкапа выбрана': 'Auto backup folder selected',
    'Выбор папки доступен только в Windows-версии.': 'Folder selection is available only in the Windows version.',
    'Включено: автобэкап сохраняет копию vault.nce при входе с выбранной частотой (в data/exports на Windows, Download/NoteClean на Android).':
      'Enabled: the auto backup saves a copy of vault.nce on sign-in with the selected frequency (to data/exports on Windows, Download/NoteClean on Android).',
    'Выключено: автоматический резервный экспорт не выполняется.': 'Disabled: automatic backup export does not run.',
    'Последний автобэкап:': 'Last auto backup:',
    'Автобэкап: копия vault.nce сохранена': 'Auto backup: vault.nce copy saved',
    'Автобэкап: не удалось сохранить копию': 'Auto backup: could not save the copy',
    'Автобэкап включён': 'Auto backup enabled',
    'Автобэкап выключен': 'Auto backup disabled',
    /* ---------- таблицы как в Excel — отдельный раздел (1.2.15) ---------- */
    'Таблицы': 'Tables',
    'Табл.': 'Tables',
    'Импорт таблиц из Excel или CSV': 'Import tables from Excel or CSV',
    'Масштаб таблицы': 'Table zoom',
    'Отдалить таблицу (Ctrl + колесо вниз)': 'Zoom out the table (Ctrl + wheel down)',
    'Приблизить таблицу (Ctrl + колесо вверх)': 'Zoom in the table (Ctrl + wheel up)',
    'Сбросить масштаб до 100%': 'Reset zoom to 100%',
    'Импорт таблиц': 'Import tables',
    'Импорт из Excel': 'Import from Excel',
    'Импортирована таблица': 'Table imported',
    'Экспорт в Excel (.xlsx)': 'Export to Excel (.xlsx)',
    'Экспорт в Excel': 'Export to Excel',
    'Таблицы в одну книгу Excel': 'Tables in one Excel workbook',
    'Без пароля файл сможет открыть любой, у кого он окажется.': 'Without a password, anyone who gets the file can open it.',
    'Пароль файла (необязательно)': 'File password (optional)',
    'Сохранено в Download/NoteClean': 'Saved to Download/NoteClean',
    'Сохранено в data/exports': 'Saved to data/exports',
    '(с паролем)': '(with a password)',
    'Таблица уже изменена — вставку не отменить': 'The table has changed since, so the paste can no longer be undone',
    'Файл защищён паролем': 'The file is password-protected',
    'Файл Excel защищён паролем. Введите пароль, чтобы расшифровать его и импортировать таблицу.':
      'The Excel file is password-protected. Enter its password to decrypt it and import the table.',
    'Пароль файла Excel': 'Excel file password',
    'Пароль файла': 'File password',
    'Неверный пароль файла. Попробуйте ещё раз.': 'Wrong file password. Try again.',
    'Введите пароль файла.': 'Enter the file password.',
    'Расшифровываем файл Excel…': 'Decrypting the Excel file…',
    'Неверный пароль файла Excel': 'Wrong Excel file password',
    'Этот тип шифрования Excel не поддерживается — пересохраните файл в новом Excel или снимите пароль':
      'This Excel encryption type is not supported — re-save the file in a newer Excel or remove the password',
    'Не удалось расшифровать файл Excel': 'Could not decrypt the Excel file',
    'Это файл таблицы, а не файл .ncdata. Таблицы из Excel и CSV импортируются в разделе «Таблицы».':
      'This is a spreadsheet file, not an .ncdata file. Excel and CSV tables are imported in the Tables section.',
    'Не удалось разобрать файл Excel': 'Could not parse the Excel file',
    'В файле нет листов Excel': 'The file contains no Excel sheets',
    'Не удалось распаковать файл Excel': 'Could not unpack the Excel file',
    'В таблице нет данных': 'The spreadsheet has no data',
    'Формат Excel 95 (.xls) не поддерживается — сохраните файл как .xlsx': 'Excel 95 (.xls) format is not supported — save the file as .xlsx',
    'Новая таблица': 'New table',
    'Название таблицы': 'Table name',
    'Таблиц нет. Создайте первую — как лист в Excel.': 'No tables yet. Create the first one — like a sheet in Excel.',
    '+ Создать таблицу': '+ Create table',
    'Выберите таблицу слева': 'Select a table on the left',
    'Удалить таблицу': 'Delete table',
    'Удалить таблицу?': 'Delete table?',
    'Таблица будет удалена безвозвратно.': 'The table will be permanently deleted.',
    'Добавить строку внизу': 'Add a row at the bottom',
    'Добавить столбец справа': 'Add a column on the right',
    'Удалить последнюю строку': 'Delete the last row',
    'Удалить последний столбец': 'Delete the last column',
    '+ Строка': '+ Row',
    '+ Столбец': '+ Column',
    '− Строка': '− Row',
    '− Столбец': '− Column',
    'Формулы: =A1+B1, =SUM(A1:A5), =AVERAGE(A1:A5), =MIN(A1:A5), =MAX(A1:A5), =COUNT(A1:A5), =PRODUCT(A1:A5), =ROUND(A1;2), =ABS(A1), =SQRT(A1), =IF(A1>10;1;0). В ячейке виден результат, формула — при нажатии на ячейку.':
      'Formulas: =A1+B1, =SUM(A1:A5), =AVERAGE(A1:A5), =MIN(A1:A5), =MAX(A1:A5), =COUNT(A1:A5), =PRODUCT(A1:A5), =ROUND(A1;2), =ABS(A1), =SQRT(A1), =IF(A1>10;1;0). A cell shows the result; click a cell to see its formula.',

    /* ---------- настройки: биометрия/скриншоты/орфография ---------- */
    'Включить вход по биометрии': 'Enable biometric sign-in',
    'Не требуется: профиль без пароля открывается сразу.': 'Not required: a passwordless profile opens immediately.',
    'На этом устройстве биометрия не настроена.': 'Biometrics are not set up on this device.',
    'Включено: профиль можно открыть отпечатком/лицом.': 'Enabled: the profile can be opened with a fingerprint/face.',
    'Доступно: включите, чтобы входить без пароля.': 'Available: enable it to sign in without a password.',
    'Биометрия недоступна.': 'Biometrics are unavailable.',
    'Вход по биометрии выключен.': 'Biometric sign-in is disabled.',
    'Профиль переключён.': 'The profile was switched.',
    'биометрия не подтверждена': 'biometrics not confirmed',
    'Не удалось включить: пароль не подходит.': 'Could not enable: the password is incorrect.',
    'не удалось подтвердить личность': 'could not verify identity',
    'не удалось открыть диалог': 'could not open the dialog',
    'Скриншоты и запись экрана': 'Screenshots and screen recording',
    'Разрешить скриншоты и запись экрана': 'Allow screenshots and screen recording',
    'Разрешено: экран можно снимать и записывать.': 'Allowed: the screen can be captured and recorded.',
    'Запрещено: экран закрыт для скриншотов и записи.': 'Forbidden: the screen is blocked for screenshots and recording.',
    'Скриншоты разрешены': 'Screenshots allowed',
    'Скриншоты запрещены': 'Screenshots forbidden',
    /* Windows: скрытие окна от захвата (WDA_EXCLUDEFROMCAPTURE) */
    'Скрывать окно на скриншотах и в записи экрана': 'Hide the window from screenshots and screen recording',
    'Включено: окно не попадёт на скриншоты и в запись экрана.': 'On: the window will not appear in screenshots or screen recordings.',
    'Выключено: окно можно снимать и записывать.': 'Off: the window can be captured and recorded.',
    'Не удалось включить защиту: нужна Windows 10 версии 2004 или новее.': 'Could not enable protection: Windows 10 version 2004 or newer is required.',
    'Защита от скриншотов недоступна в этой версии Windows': 'Screenshot protection is unavailable on this version of Windows',
    'Окно скрыто от скриншотов и записи': 'Window hidden from screenshots and recording',
    'Скриншоты и запись разрешены': 'Screenshots and recording allowed',
    'Орфография': 'Spell check',
    'Слова из «Добавить в словарь» (Windows) сохраняются в папке data рядом с программой.': 'Words added via “Add to dictionary” (Windows) are stored in the data folder next to the app.',
    'Проверка правописания (русский + английский)': 'Spell check (Russian + English)',
    'Включено: подчёркиваются ошибки в русском и английском.': 'Enabled: errors in Russian and English are underlined.',
    'Выключено: текст не проверяется.': 'Disabled: the text is not checked.',
    'Орфография включена': 'Spell check enabled',
    'Орфография выключена': 'Spell check disabled',

    /* ---------- настройки: журнал/бэкап/экспорт ---------- */
    'Журнал действий': 'Activity log',
    'Записывать действия в профиле': 'Record actions in profile',
    'Очистить журнал': 'Clear log',
    'Журнал действий включён': 'Activity log enabled',
    'Журнал действий выключен': 'Activity log disabled',
    'Журнал уже пуст': 'The log is already empty',
    'Очистить журнал?': 'Clear the log?',
    'Все записи журнала действий будут удалены.': 'All activity log entries will be deleted.',
    'Журнал очищен': 'Log cleared',
    'Резервная копия': 'Backup',
    'Файл копии полностью зашифрован — открывается только вашим паролем. На Android сохраняется в Download/NoteClean (приложение «Файлы» → Загрузки → NoteClean), на Windows — в data/exports рядом с exe.':
      'The backup file is fully encrypted — it opens only with your password. On Android it is saved to Download/NoteClean (Files app → Downloads → NoteClean); on Windows — to data/exports next to the exe.',
    'На Android сохраняется в Download/NoteClean (приложение «Файлы» → Загрузки → NoteClean), на Windows — в data/exports рядом с exe.':
      'On Android it is saved to Download/NoteClean (Files app → Downloads → NoteClean); on Windows — to data/exports next to the exe.',
    'На Windows сохраняется в data/exports рядом с exe.': 'On Windows it is saved to data/exports next to the exe.',
    'Файл копии полностью зашифрован — открывается только вашим паролем. На Android сохраняется в Download/NoteClean (приложение «Файлы» → Загрузки → NoteClean), на Windows — в data/exports рядом с exe.':
      'The backup file is fully encrypted — it opens only with your password. On Android it is saved to Download/NoteClean (Files app → Downloads → NoteClean); on Windows — to data/exports next to the exe.',
    'Экспорт vault.nce': 'Export vault.nce',
    'Импорт vault.nce': 'Import vault.nce',
    'Файл копии сохранён (': 'Backup saved (',
    ') в ': ') to ',
    '(приложение «Файлы» → Загрузки → NoteClean)': '(Files app → Downloads → NoteClean)',
    'Экспорт выполнен': 'Export completed',
    'Экспорт резервной копии vault.nce': 'Vault.nce backup export',
    'Импорт хранилища?': 'Import the vault?',
    'Текущее хранилище будет <b>заменено</b> файлом копии. Все несохранённые данные на этом устройстве потеряются.':
      'The current vault will be <b>replaced</b> by the backup file. All unsaved data on this device will be lost.',
    'Импортировано. Блокировка…': 'Imported. Locking…',
    'Хранилище импортировано': 'Vault imported',
    'Экспорт данных (читаемые форматы)': 'Export data (readable formats)',
    'Заметки выгружаются обычными файлами — можно открыть в Блокноте, Word или любом редакторе.':
      'Notes are exported as ordinary files — open them in Notepad, Word or any editor.',
    'Профиль без пароля — DOCX сохраняется без шифрования (пароля у профиля нет).':
      'Passwordless profile — DOCX is saved without encryption (the profile has no password).',
    'Шифруем DOCX паролем профиля…': 'Encrypting DOCX with the profile password…',
    'Экспорт DOCX с паролем': 'Export DOCX with a password',
    'Зашифровать и сохранить': 'Encrypt and save',
    'DOCX будет зашифрован паролем профиля': 'DOCX will be encrypted with the profile password',
    '(AES-256, ECMA-376). Word запросит этот пароль при открытии файла.':
      '(AES-256, ECMA-376). Word will ask for this password when opening the file.',
    'Пароль профиля': 'Profile password',
    'Пароль не совпадает с паролем профиля.': 'The password does not match the profile password.',
    'Файлы сохраняются в: Download/NoteClean/': 'Files are saved to: Download/NoteClean/',
    'Файлы сохраняются в: папка приложения/data/exports/': 'Files are saved to: app folder/data/exports/',
    'шифрование DOCX недоступно': 'DOCX encryption is unavailable',
    'Имя сохранено': 'Name saved',
    'Имя устройства изменено': 'Device name changed',

    /* ---------- настройки: статистика/о приложении/профили ---------- */
    'Статистика': 'Statistics',
    'Записей': 'Records',
    'Всего зашифрованных кадров в файле хранилища: заметки, узлы, таблицы и настройки вместе':
      'Total encrypted frames in the vault file: notes, nodes, tables and settings together',
    'Данные (чистые)': 'Data (plain)',
    'Сколько места занимают данные до шифрования (открытый размер)':
      'How much space the data takes before encryption (plain size)',
    'Файл (зашифровано)': 'File (encrypted)',
    'Сколько занимает сам файл vault.nce на диске — уже с шифрованием':
      'How much the vault.nce file itself takes on disk — already encrypted',
    'Накладные расходы': 'Overhead',
    'Прирост размера из-за шифрования: 36 байт на каждую запись (nonce + тег + номер)':
      'Size increase due to encryption: 36 bytes per record (nonce + tag + number)',
    'Заметок': 'Notes',
    'Количество созданных заметок': 'Number of notes created',
    'Узлов графа': 'Graph nodes',
    'Узлов «паутины» — сущностей, связанных нитями': '“Web” nodes — entities connected by threads',
    'Алгоритм выделения ключа из пароля: Argon2id (или PBKDF2, если Argon2 недоступен)':
      'Key derivation algorithm: Argon2id (or PBKDF2 if Argon2 is unavailable)',
    'О приложении': 'About',
    'Версия приложения:': 'App version:',
    '· версия данных: NoteCleanVault v1. Идентичность устройства:': '· data version: NoteCleanVault v1. Device identity:',
    'Обратная связь:': 'Feedback:',
    '· через Issues репозитория.': '· via the repository’s Issues.',
    'Авторы: Zентриzт, misikovich ·': 'Authors: Zентриzт, misikovich ·',
    'СЕРКРЕТНЫЙ ДИПСИК API': 'SECRET DEEPSEEK API',
    'Профили': 'Profiles',
    'Текущий профиль «': 'Current profile “',
    'Переименовать профиль…': 'Rename profile…',
    'Переименовать профиль': 'Rename profile',
    'Убрать профиль из списка': 'Remove profile from list',
    'Убрать профиль из списка…': 'Remove profile from list…',
    'Убрать профиль из списка?': 'Remove profile from the list?',
    'Убрать': 'Remove',
    'Профиль переименован': 'Profile renamed',
    'Профиль не найден.': 'Profile not found.',
    'Новый профиль': 'New profile',
    'Название профиля': 'Profile name',
    'Например: Работа': 'For example: Work',
    'Новый профиль — отдельное хранилище со своим паролем. Данные разных профилей не смешиваются.':
      'A new profile is a separate vault with its own password. Data from different profiles is not mixed.',
    'Введите название профиля.': 'Enter a profile name.',
    'Профиль с таким именем уже существует.': 'A profile with this name already exists.',
    'Профиль': 'Profile',
    'перестанет показываться в списке: приложение его забудет и не будет спрашивать пароль. Файлы профиля останутся на диске.':
      'will stop appearing in the list: the app forgets it and will not ask for its password. The profile files stay on disk.',

    /* ---------- ошибки ядра ---------- */
    'Не файл хранилища NoteClean': 'Not a NoteClean vault file',
    'Неверный пароль или файл-ключ': 'Wrong password or key file',
    'Старый пароль не подходит': 'The old password is incorrect',
    'Неподдерживаемый wrap': 'Unsupported wrap',
    'Неподдерживаемая версия wrap': 'Unsupported wrap version',
    'Кадр слишком короткий': 'Frame too short',
    'Нарушён порядок кадров': 'Frame order violated',
    'Манифест слишком короткий': 'Manifest too short',
    'Повреждён служебный кадр манифеста': 'Manifest service frame is corrupted',
    'Манифест хранилища не прошёл проверку подлинности': 'Vault manifest failed authentication',
    'Формат локального файла не поддерживается': 'Local file format is not supported',
    'Нет заголовка': 'No header',
    'Заголовок повреждён': 'Header is corrupted',
    'Лишние байты в конце файла': 'Extra bytes at the end of the file',
    'Отсутствует аутентифицированный манифест хранилища': 'Authenticated vault manifest is missing',
    'Служебный кадр манифеста не на своём месте': 'Manifest service frame is in the wrong place',
    'Манифест повреждён': 'Manifest is corrupted',
    'Число записей не совпадает с манифестом': 'The number of records does not match the manifest',
    'Сообщение слишком большое': 'Message too large',
    'Кадр короче заголовка': 'Frame shorter than the header',
    'Плохой индекс кадра': 'Bad frame index',
    'Несогласованные части': 'Inconsistent parts',
    'Дубль части': 'Duplicate part',
    'Плохая часть сообщения': 'Bad message part',
    'Повреждённая часть сообщения': 'Corrupted message part',
    'h1 не JSON': 'h1 is not JSON',
    'Плохой h1': 'Bad h1',
    'Подпись h1 неверна': 'h1 signature is invalid',
    'h2 не JSON': 'h2 is not JSON',
    'Плохой h2': 'Bad h2',
    'h2 без h1': 'h2 without h1',
    'rA не совпал (подменён h1)': 'rA mismatch (h1 substituted)',
    'Подпись h2 неверна': 'h2 signature is invalid',
    'Ещё не дошли до подтверждения': 'Confirmation not reached yet',
    'Сопряжение отклонено пользователем': 'Pairing rejected by the user',
    'ok не JSON': 'ok is not JSON',
    'Ожидался ok': 'Expected ok',
    'Маркер ok неверен': 'ok token is invalid',
    'Сообщение до установления сессии': 'Message before the session is established',
    'Неожиданный h1': 'Unexpected h1',
    'Хеш записи не совпал с digest': 'Record hash does not match the digest',
    'Синхронизация прервана: устройство не отвечает': 'Sync interrupted: the device is not responding',
    'Уже запущен': 'Already running',
    'Слишком короткий: нужно минимум 8 символов': 'Too short: at least 8 characters required',
    'Пароль должен содержать минимум 8 символов.': 'The password must contain at least 8 characters.',
    'Очень слабый: один повторяющийся символ': 'Very weak: a single repeated character',
    'Пароль из одного повторяющегося символа легко угадать — придумайте другой.':
      'A password made of one repeated character is easy to guess — choose another.',
    'Очень слабый: мало разных символов': 'Very weak: too few distinct characters',
    'Слишком мало разных символов (меньше 3) — такой пароль легко перебрать.':
      'Too few distinct characters (fewer than 3) — such a password is easy to brute-force.',
    'Очень слабый: повторяющийся шаблон': 'Very weak: a repeating pattern',
    'Пароль состоит из повторяющегося шаблона — придумайте другой.':
      'The password consists of a repeating pattern — choose another.',
    'Очень слабый: простая последовательность': 'Very weak: a simple sequence',
    'Пароль — простая последовательность символов (например, 12345678) — придумайте другой.':
      'The password is a simple character sequence (for example, 12345678) — choose another.',
    'Очень слабый: ряд клавиатуры': 'Very weak: a keyboard row',
    'Пароль содержит длинный ряд символов с клавиатуры — придумайте другой.':
      'The password contains a long keyboard row — choose another.',
    'Очень слабый: популярный пароль': 'Very weak: a popular password',
    'Этот пароль есть в списке самых распространённых — придумайте другой.':
      'This password is on the list of the most common ones — choose another.',
    'Отличный пароль': 'Excellent password',
    'Хороший пароль': 'Good password',
    'Средний пароль': 'Medium password',
    'Слабый пароль': 'Weak password',
    'Слишком простой пароль — придумайте другой.': 'The password is too simple — choose another.',
    'Пароли не совпадают.': 'The passwords do not match.',
    'Выберите файл-ключ или снимите галку.': 'Choose a key file or uncheck the box.',
    'Хранилище создано (без пароля)': 'Vault created (no password)',
    'Хранилище создано': 'Vault created',
    'Хранилище создано: пароль не задан — вход без пароля':
      'Vault created: no password set — sign in without a password',
    'Файл слишком мал — это не хранилище NoteClean': 'The file is too small — this is not a NoteClean vault',
    'Не файл хранилища NoteClean (нет заголовка)': 'Not a NoteClean vault file (no header)',
    'Не файл хранилища NoteClean (заголовок повреждён)': 'Not a NoteClean vault file (header corrupted)',
    'В файле нет параметров шифрования NoteClean': 'The file has no NoteClean encryption parameters',
    'Хранилище импортировано — вход без пароля': 'Vault imported — sign in without a password',
    'Хранилище импортировано — введите пароль': 'Vault imported — enter the password',
    'Сначала заблокируйте хранилище': 'Lock the vault first',
    'Импортировать vault.nce?': 'Import vault.nce?',
    'Файл хранилища не найден.': 'Vault file not found.',
    'Профиль переключён во время входа.': 'The profile was switched during sign-in.',
    'Биометрия: привязка не подходит к этому профилю — включите её заново в настройках':
      'Biometrics: the binding does not match this profile — enable it again in settings',
    'Неверный пароль или файл-ключ.': 'Wrong password or key file.',
    'файл повреждён или изменён': 'the file is corrupted or modified',
    'Ширина раздела сброшена': 'Section width reset',
    'Windows-ПК': 'Windows PC',
    'плохой ответ': 'bad response',
    'пустой ответ биометрии': 'empty biometric response',
    'ответ биометрии относится к другому профилю': 'the biometric response belongs to another profile',
    'биометрия доступна только на Android': 'biometrics are available on Android only',
    'слишком большой DOCX для экспорта (нужен DIFAT)': 'DOCX too large to export (DIFAT required)',
    'WebCrypto недоступен': 'WebCrypto unavailable',

    /* ---------- 2.3: порт из нашего 1.3.1 (дизайн, цепочки, .ncdata, haptics) ---------- */
    'Дизайн интерфейса': 'Interface design',
    'NoteClean 2 · Ink (по умолчанию)': 'NoteClean 2 · Ink (default)',
    'Material 3 · Pixel': 'Material 3 · Pixel',
    'Office · классический (до 1.3.0)': 'Office · classic (pre-1.3.0)',
    'NoteClean 2 · Ink: исходный дизайн 2.x — графит с коралловым акцентом #F26B4F, шрифт IBM Plex.':
      'NoteClean 2 · Ink: the original 2.x look — graphite with a coral accent #F26B4F and IBM Plex.',
    'Material 3 (Google Pixel): базовая тёмная палитра Material You — лавандовый акцент #D0BCFF, тёмные поверхности #141218–#36343B, скругления 12–28 px, кнопки-пилюли.':
      'Material 3 (Google Pixel): the baseline dark Material You palette — lavender accent #D0BCFF, dark surfaces #141218–#36343B, 12–28 px radii, pill buttons.',
    'Office (классический), дизайн до 1.3.0: тёмная тема Fluent/Office, фон #1F1F1F, акцент #0F6CBD и #60CDFF, скругления 4 px.':
      'Office (classic), the design before 1.3.0: dark Fluent/Office theme, #1F1F1F background, #0F6CBD and #60CDFF accents, 4 px radii.',
    'Office (классический): оформление как в 1.3 — тёмная тема Fluent/Office, панели #2B2B2B, акцент #0F6CBD и #60CDFF, скругления 4 px, Segoe UI.':
      'Office (classic): the 1.3 look — dark Fluent/Office theme, #2B2B2B panels, #0F6CBD and #60CDFF accents, 4 px radii, Segoe UI.',

    'Цепочки': 'Chains',
    'Новая цепочка': 'New chain',
    'Цепочек пока нет': 'No chains yet',
    'Создать цепочку': 'Create chain',
    'Выберите цепочку слева': 'Select a chain on the left',
    'Название цепочки': 'Chain name',
    'Удалить цепочку': 'Delete chain',
    'Описание / цель': 'Description / goal',
    'Шаг': 'Step',
    'в плане': 'planned',
    'сделано': 'done',
    'зацепка': 'lead',
    '(без названия)': '(untitled)',
    '(удалённая запись)': '(deleted record)',
    'Ссылка на заметку или узел…': 'Link to a note or node…',
    'Заменить ссылку': 'Change link',
    'Выше': 'Up',
    'Ниже': 'Down',
    'Сменить статус': 'Change status',
    'Удалить шаг': 'Delete step',
    'Удалить шаг?': 'Delete step?',
    'Комментарий / что сделано…': 'Comment / what was done…',
    '— без ссылки —': '— no link —',
    'Ссылка на запись:': 'Link to a record:',
    'Шаг цепочки': 'Chain step',
    'Выбрать': 'Select',
    'Удалить цепочку?': 'Delete chain?',
    'Шаги будут удалены безвозвратно.': 'The steps will be deleted permanently.',
    'Цепочка': 'Chain',

    'Экспорт и импорт данных (.ncdata)': 'Export and import data (.ncdata)',
    'Перенос заметок, таблиц, цепочек и паутин: можно выбрать отдельные записи или всё сразу (с папками, тегами, архивом, вложениями и формулами). Файл .ncdata шифруется паролем, который вы задаёте при экспорте; без пароля его не открыть. Старые незашифрованные файлы .ncdata по-прежнему импортируются.':
      'Transfer notes, tables, chains and webs: pick individual records or everything at once (with folders, tags, archive, attachments and formulas). The .ncdata file is encrypted with a password you set on export; without it the file cannot be opened. Old unencrypted .ncdata files can still be imported.',
    'Файл .ncdata будет зашифрован. Введите пароль и повторите его — без пароля импортировать файл не получится.':
      'The .ncdata file will be encrypted. Enter a password and repeat it — without the password the file cannot be imported.',
    'Шифрование файла .ncdata': 'Encrypting the .ncdata file',
    'Файл .ncdata зашифрован. Введите пароль, чтобы расшифровать его и импортировать данные.':
      'The .ncdata file is encrypted. Enter its password to decrypt it and import the data.',
    'Пароль файла .ncdata': '.ncdata file password',
    'Импорт отменён.': 'Import cancelled.',
    'Слишком много неверных попыток — импорт отменён.': 'Too many wrong attempts — import cancelled.',
    'Файл .ncdata повреждён или не поддерживается': 'The .ncdata file is damaged or not supported',
    'Экспорт данных (.ncdata)': 'Export data (.ncdata)',
    'Отметьте записи, которые нужно включить в файл .ncdata.': 'Tick the records to include in the .ncdata file.',
    /* читаемый экспорт: содержимое файлов всегда на русском, эти ключи —
       для окна выбора, итоговых строк и журнала */
    'NoteClean — экспорт данных': 'NoteClean — data export',
    'Таблица': 'Table', 'Паутины': 'Webs', 'Узлы:': 'Nodes:', 'Связи:': 'Connections:',
    '(пустая таблица)': '(empty table)', '(шагов нет)': '(no steps)', '(узлов нет)': '(no nodes)',
    '(DOCX без пароля)': '(DOCX without a password)', '(с паролем профиля)': '(with the profile password)',
    'Выбрать всё': 'Select all',
    'Снять всё': 'Clear all',
    'Выбрано:': 'Selected:',
    'Отметьте хотя бы одну запись для экспорта.': 'Select at least one record to export.',
    'Экспортировать': 'Export',
    'архив': 'archived',
    'Заметки (включая архив)': 'Notes (including archive)',
    'Паутины (узлы и связи)': 'Webs (nodes and links)',
    'Экспортировать данные': 'Export data',
    'Импортировать данные': 'Import data',
    'Импорт добавляет записи из файла в текущий профиль: существующие заметки, таблицы, цепочки и паутины не заменяются и не удаляются. Ссылки шагов цепочек и связи паутин переназначаются на импортированные записи.':
      'Import adds records from the file to the current profile: existing notes, tables, chains and webs are not replaced or deleted. Chain step links and web edges are remapped to the imported records.',
    'Отметьте хотя бы один раздел для экспорта.': 'Select at least one section to export.',
    'Нечего экспортировать': 'Nothing to export',
    'Нет данных для экспорта.': 'No data to export.',
    'Экспорт данных выполнен': 'Data exported',
    'Данные импортированы': 'Data imported',
    'Не удалось записать файл.': 'Could not write the file.',
    'Файл не в кодировке UTF-8': 'The file is not UTF-8 encoded',
    'Файл повреждён — это не JSON': 'The file is corrupted — not JSON',
    'Файлы сохраняются в: Download/NoteClean/': 'Files are saved to: Download/NoteClean/',
    'Файлы сохраняются в: папка приложения/data/exports/': 'Files are saved to: app folder/data/exports/',

    'Тактильный отклик': 'Haptic feedback',
    'Короткая вибрация подтверждает нажатия, переключения и перетаскивание — как в Material Design. Работает, если в системе включена вибрация.':
      'Short vibration confirms taps, toggles and drags — like in Material Design. Works when vibration is enabled in the system.',
    'Вибрация при действиях': 'Vibrate on actions',
    'Включено: нажатия, переключения и перетаскивание сопровождаются короткой вибрацией.':
      'On: taps, toggles and drags are accompanied by a short vibration.',
    'Выключено: приложение не вибрирует.': 'Off: the app does not vibrate.',
    'Вибрация включена': 'Vibration on',
    'Вибрация выключена': 'Vibration off',

    'Заметка ·': 'Note ·',
    'Узел ·': 'Node ·',
    'Цепочка ·': 'Chain ·',
    'в папку Download/NoteClean.': 'to Download/NoteClean.',
    'в папку data/exports.': 'to data/exports.',
    'Office · классический': 'Office · classic'
  };

  /* ==================== правила для составных строк ==================== */
  /* Каждое правило — [RegExp, функция(match) → строка]. Проверяются по
   * порядку; первое совпадение выигрывает. */
  var RULES = [
    /* строка журнала: [12:34:56] текст */
    [/^\[([^\]]+)\]\s+(.+)$/, function (m) { return '[' + m[1] + '] ' + tr(m[2], 1); }],

    /* автоблокировка/тайм-аут */
    [/^Хранилище зашифровано\. Автоблокировка — через (.+) бездействия\.$/,
      function (m) { return 'The vault is encrypted. Auto-lock after ' + units(m[1]) + ' of inactivity.'; }],
    [/^Слишком много неудачных попыток входа\. Повторите через (.+)\.$/,
      function (m) { return 'Too many failed sign-in attempts. Try again in ' + units(m[1]) + '.'; }],
    [/^Неверный пароль или файл-ключ\. (Слишком много неудачных попыток входа\..+)$/,
      function (m) { return 'Wrong password or key file. ' + tr(m[1], 1); }],
    [/^Неверный пароль или файл-ключ\. Осталось попыток: (\d+)\.$/,
      function (m) { return 'Wrong password or key file. Attempts left: ' + m[1] + '.'; }],
    [/^Осталось попыток: (\d+)\.$/, function (m) { return 'Attempts left: ' + m[1] + '.'; }],

    /* ошибки и префиксы */
    [/^Ошибка сохранения: (.+)$/, function (m) { return 'Save error: ' + tr(m[1], 1); }],
    [/^Ошибка экспорта: (.+)$/, function (m) { return 'Export error: ' + tr(m[1], 1); }],
    [/^Ошибка импорта: (.+)$/, function (m) { return 'Import error: ' + tr(m[1], 1); }],
    [/^Ошибка приёма: (.+)$/, function (m) { return 'Receive error: ' + tr(m[1], 1); }],
    [/^Ошибка кадра: (.+)$/, function (m) { return 'Frame error: ' + tr(m[1], 1); }],
    [/^Ошибка доступа к файлам: (.+)$/, function (m) { return 'File access error: ' + tr(m[1], 1); }],
    [/^Ошибка: (.+)$/, function (m) { return 'Error: ' + tr(m[1], 1); }],
    [/^Не удалось создать хранилище: (.+)$/, function (m) { return 'Could not create the vault: ' + tr(m[1], 1); }],
    [/^Не удалось импортировать: (.+)$/, function (m) { return 'Could not import: ' + tr(m[1], 1); }],
    [/^Импорт не удался: (.+)$/, function (m) { return 'Import failed: ' + tr(m[1], 1); }],
    [/^Не удалось открыть выбор файла: (.+)$/, function (m) { return 'Could not open the file picker: ' + tr(m[1], 1); }],
    [/^Не удалось включить: пароль не подходит\.(.*)$/,
      function (m) { return 'Could not enable: the password is incorrect.' + tr(m[1], 1); }],
    [/^Не удалось включить: (.+)$/, function (m) { return 'Could not enable: ' + tr(m[1], 1); }],
    [/^Не удалось импортировать файл (.+)$/, function (m) { return 'Could not import file ' + m[1]; }],
    [/^Не удалось импортировать (.+)$/, function (m) { return 'Could not import ' + m[1]; }],

    /* профили, вход, биометрия */
    [/^Создан профиль «(.+)»$/, function (m) { return 'Profile “' + m[1] + '” created'; }],
    [/^Профиль «(.+)» убран из списка$/, function (m) { return 'Profile “' + m[1] + '” removed from the list'; }],
    [/^Вход в профиль «(.+)»$/, function (m) { return 'Signed in to profile “' + tr(m[1], 1) + '”'; }],
    [/^Автоматический резервный экспорт vault\.nce \((\d{4}-\d{2}(?:-\d{2})?)\)$/, function (m) { return 'Automatic backup export of vault.nce (' + m[1] + ')'; }],
    [/^Частота автобэкапа: (day|week|month)$/, function (m) { return 'Auto backup frequency: ' + m[1]; }],
    [/^Папка автобэкапа: (.+)$/, function (m) { return 'Auto backup folder: ' + tr(m[1], 1); }],
    [/^Не удалось выбрать папку: (.+)$/, function (m) { return 'Could not choose the folder: ' + tr(m[1], 1); }],
    [/^Биометрия: сохранённый пароль не подходит к профилю «(.+)»\. Включите вход по биометрии заново в настройках этого профиля\.$/,
      function (m) { return 'Biometrics: the saved password does not match profile “' + m[1] + '”. Enable biometric sign-in again in this profile’s settings.'; }],
    [/^Биометрия: (.+)$/, function (m) { return 'Biometrics: ' + tr(m[1], 1); }],
    [/^Биометрия недоступна: (.+)$/, function (m) { return 'Biometrics unavailable: ' + tr(m[1], 1); }],
    [/^Биометрия выключена для профиля «(.+)»$/, function (m) { return 'Biometrics disabled for profile “' + m[1] + '”'; }],
    [/^Биометрия включена для профиля «(.+)»$/, function (m) { return 'Biometrics enabled for profile “' + m[1] + '”'; }],
    [/^Вход по биометрии включён для профиля «(.+)»$/, function (m) { return 'Biometric sign-in enabled for profile “' + m[1] + '”'; }],
    [/^Подтвердите пароль профиля «(.+)» — он будет зашифрован ключом Android Keystore и защищён биометрией\. У каждого профиля своя привязка\.$/,
      function (m) { return 'Confirm the password of profile “' + m[1] + '” — it will be encrypted with the Android Keystore key and protected by biometrics. Each profile has its own binding.'; }],

    /* бэкап/экспорт */
    [/^Файл копии сохранён \((.+)\) в (.+)\.$/,
      function (m) {
        var place = String(m[2]).replace(' (приложение «Файлы» → Загрузки → NoteClean)', ' (Files app → Downloads → NoteClean)');
        return 'Backup saved (' + m[1] + ') to ' + place + '.';
      }],
    [/^Экспортировано \((.+), (\d+) заметок\) в папку Download\/NoteClean\.$/,
      function (m) { return 'Exported (' + m[1] + ', ' + m[2] + ' notes) to the Download/NoteClean folder.'; }],
    [/^Экспортировано \((.+), (\d+) заметок\) в папку data\/exports\.$/,
      function (m) { return 'Exported (' + m[1] + ', ' + m[2] + ' notes) to the data/exports folder.'; }],
    [/^Экспорт (.+) выполнен$/, function (m) { return 'Export ' + m[1] + ' completed'; }],
    [/^Экспорт заметок: (.+)$/, function (m) { return 'Notes export: ' + tr(m[1], 1); }],

    /* настройки/журнал */
    [/^Автоблокировка: (.+)$/, function (m) { return 'Auto-lock: ' + tr(m[1], 1); }],
    [/^Записей: (\d+)$/, function (m) { return 'Records: ' + m[1]; }],
    [/^Размер карточек: (.+)$/, function (m) { return 'Note card size: ' + tr(m[1], 1); }],
    [/^Новый пароль слишком простой: (.+)$/, function (m) { return 'The new password is too weak: ' + tr(m[1], 1); }],
    [/^Пароль обновлён · биометрия отключена — включите её заново$/,
      function () { return 'Password updated · biometrics disabled — enable it again'; }],
    [/^Пароль\/файл-ключ обновлены; биометрия отключена$/,
      function () { return 'Password/key file updated; biometrics disabled'; }],
    [/^Импортировано заметок: (\d+)$/, function (m) { return 'Notes imported: ' + m[1]; }],
    [/^Импорт заметок: (\d+)$/, function (m) { return 'Notes import: ' + m[1]; }],
    [/^Импортировано таблиц: (\d+)$/, function (m) { return 'Tables imported: ' + m[1]; }],
    [/^Импорт таблиц: (\d+)$/, function (m) { return 'Tables import: ' + m[1]; }],
    [/^Встроенная проверка орфографии: русский и английский, словари из системы, интернет не используется\. Список молодёжных слов \((\d+) слов: краш, вайб, рилс, кринж, bruh, rizz…\) хранится локально в приложении\.(.*)$/,
      function (m) {
        return 'Built-in spell check: Russian and English, system dictionaries, no internet is used. The youth-slang list (' +
          m[1] + ' words: krash, vaib, rils, krinzh, bruh, rizz…) is stored locally in the app.' +
          (m[2] && m[2].trim() ? ' ' + tr(m[2], 1) : '');
      }],

    /* заметки/цепочки/паутина */
    [/^Изменено: (.+?)( · копия при конфликте)?$/,
      function (m) { return 'Modified: ' + m[1] + (m[2] ? ' · conflict copy' : ''); }],
    [/^Архив: (.+)$/, function (m) { return 'Archive: ' + m[1]; }],
    [/^Вставлено изображение: (.+)$/, function (m) { return 'Image inserted: ' + m[1]; }],
    [/^Форматирование: (.+)$/, function (m) { return 'Formatting: ' + tr(m[1], 1); }],
    [/^(\d+) шагов · (\d+) готово · (.+)$/,
      function (m) { return m[1] + (Number(m[1]) === 1 ? ' step · ' : ' steps · ') + m[2] + ' done · ' + m[3]; }],
    [/^(\d+) шагов · (\d+) готово$/, function (m) { return m[1] + (Number(m[1]) === 1 ? ' step · ' : ' steps · ') + m[2] + ' done'; }],
    [/^(\d+) шагов · (.+)$/, function (m) { return m[1] + (Number(m[1]) === 1 ? ' step · ' : ' steps · ') + m[2]; }],
    [/^(\d+) шагов$/, function (m) { return m[1] + (Number(m[1]) === 1 ? ' step' : ' steps'); }],
    [/^Заметка · (.+)$/, function (m) { return 'Note · ' + m[1]; }],
    [/^Узел · (.+)$/, function (m) { return 'Node · ' + m[1]; }],
    [/^Цепочка · (.+)$/, function (m) { return 'Chain · ' + m[1]; }],
    [/^Путь: (\d+) (?:связь|связи|связей)$/,
      function (m) { return 'Path: ' + m[1] + ' ' + (Number(m[1]) === 1 ? 'link' : 'links'); }],
    [/^Вид паутины: (.+)\. Нажмите, чтобы переключить\.$/,
      function (m) { return 'Web view: ' + tr(m[1], 1) + '. Click to switch.'; }],
    [/^Создана паутина «(.+)»$/, function (m) { return 'Web “' + m[1] + '” created'; }],
    [/^Удалить паутину «(.+)»\?$/, function (m) { return 'Delete web “' + m[1] + '”?'; }],
    /* папки заметок (имена папок — данные пользователя, не переводятся) */
    [/^Удалить папку «(.+)»\?$/, function (m) { return 'Delete folder “' + m[1] + '”?'; }],
    [/^Заметка перемещена в папку «(.+)»$/, function (m) { return 'Note moved to folder “' + m[1] + '”'; }],
    /* синхронизация/передача */
    [/^Сопряжено с «(.+)»$/, function (m) { return 'Paired with “' + m[1] + '”'; }],
    [/^устройство «(.+)» добавлено в доверенные$/, function (m) { return 'device “' + m[1] + '” added to trusted'; }],
    [/^состояние: (.+)$/, function (m) { return 'state: ' + tr(m[1], 1); }],
    [/^требуется подтверждение, SAS = (.+)$/, function (m) { return 'confirmation required, SAS = ' + m[1]; }],
    [/^ошибка: (.+)$/, function (m) { return 'error: ' + tr(m[1], 1); }],
    [/^готово\. отправлено: (\d+), получено: (\d+), конфликтов: (\d+)$/,
      function (m) { return 'done. sent: ' + m[1] + ', received: ' + m[2] + ', conflicts: ' + m[3]; }],
    [/^Не удалось подключиться за (\d+) с: второе устройство не найдено$/,
      function (m) { return 'Could not connect within ' + m[1] + ' s: the second device was not found'; }],
    [/^Не удалось подключиться за (\d+) с$/, function (m) { return 'Could not connect within ' + m[1] + ' s'; }],
    [/^Никто не подключился за (\d+) с: включите синхронизацию на втором устройстве$/,
      function (m) { return 'No one connected within ' + m[1] + ' s: enable sync on the second device'; }],
    [/^Никто не подключился за (\d+) с — включите передачу на втором устройстве$/,
      function (m) { return 'No one connected within ' + m[1] + ' s — enable transfer on the second device'; }],
    [/^Никто не подключился за (\d+) с$/, function (m) { return 'No one connected within ' + m[1] + ' s'; }],
    [/^соединение установлено \((central|peripheral)\)$/, function (m) { return 'connection established (' + m[1] + ')'; }],
    [/^Синхронизация завершена: \+(\d+) \/ \+(\d+)(, конфликтов: (\d+))?$/,
      function (m) { return 'Sync complete: +' + m[1] + ' / +' + m[2] + (m[4] ? ', conflicts: ' + m[4] : ''); }],
    [/^прервано: (.+)$/, function (m) { return 'interrupted: ' + tr(m[1], 1); }],
    [/^найдено: (.+)$/, function (m) { return 'found: ' + m[1]; }],
    [/^MTU: (\d+) → полезная часть кадра (\d+) Б$/, function (m) { return 'MTU: ' + m[1] + ' → frame payload ' + m[2] + ' B'; }],
    [/^Профиль передан: (\d+) КБ$/, function (m) { return 'Profile transferred: ' + m[1] + ' KB'; }],
    [/^Передача профиля: ошибка — (.+)$/, function (m) { return 'Profile transfer: error — ' + tr(m[1], 1); }],
    [/^Передача профиля: (.+)$/, function (m) { return 'Profile transfer: ' + tr(m[1], 1); }],
    [/^Получение «(.+)»…$/, function (m) { return 'Receiving “' + m[1] + '”…'; }],

    /* защита от автоматики */
    [/^Подозрение на автоматику: (.+)$/, function (m) { return 'Suspicion of automation: ' + tr(m[1], 1); }],
    [/^Предупреждение: подозрение на автоматику \((.+)\) — блокировка$/,
      function (m) { return 'Warning: suspicion of automation (' + tr(m[1], 1) + ') — locked'; }],
    [/^Целостность хранилища нарушена: (.+)\.$/, function (m) { return 'Vault integrity violation: ' + tr(m[1], 1) + '.'; }],

    /* ошибки формата хранилища */
    [/^Повреждён кадр #(\d+)$/, function (m) { return 'Corrupted frame #' + m[1]; }],
    [/^Дублирующийся seq (\d+)$/, function (m) { return 'Duplicate seq ' + m[1]; }],
    [/^Запись #(\d+) не совпадает с манифестом \(удаление, перестановка или подмена\)$/,
      function (m) { return 'Record #' + m[1] + ' does not match the manifest (deletion, reordering or substitution)'; }],
    [/^Неизвестный handshake-тип (.+)$/, function (m) { return 'Unknown handshake type ' + m[1]; }],
    [/^Неизвестный тип сообщения (.+)$/, function (m) { return 'Unknown message type ' + m[1]; }],
    [/^Повторный msgId (.+)$/, function (m) { return 'Repeated msgId ' + m[1]; }],

    /* единицы измерения и размеры */
    [/^(\d+) мин (\d+) с$/, function (m) { return m[1] + ' min ' + m[2] + ' s'; }],
    [/^(\d+) мин$/, function (m) { return m[1] + ' min'; }],
    [/^(\d+) ч$/, function (m) { return m[1] + ' h'; }],
    [/^(\d+) сек$/, function (m) { return m[1] + ' s'; }],
    [/^(\d+) с$/, function (m) { return m[1] + ' s'; }],
    [/^(\d+) Б$/, function (m) { return m[1] + ' B'; }],
    [/^(\d+(?:[.,]\d+)?) КБ$/, function (m) { return m[1].replace(',', '.') + ' KB'; }],
    [/^(\d+(?:[.,]\d+)?) МБ$/, function (m) { return m[1].replace(',', '.') + ' MB'; }],

    /* ---------- 2.3: порт из нашего 1.3.1 ---------- */
    /* дизайн интерфейса */
    [/^Дизайн интерфейса: (.+)$/, function (m) { return 'Interface design: ' + tr(m[1], 1); }],

    /* цепочки: счётчик, префиксы ссылок */
    [/^(\d+) шагов(?: · (\d+) готово)?(?: · (.+))?$/, function (m) {
      return m[1] + ' steps' + (m[2] ? ' · ' + m[2] + ' done' : '') + (m[3] ? ' · ' + tr(m[3], 1) : '');
    }],
    [/^Заметка · (.*)$/, function (m) { return 'Note · ' + m[1]; }],
    [/^Узел · (.*)$/, function (m) { return 'Node · ' + m[1]; }],
    [/^Цепочка · (.*)$/, function (m) { return 'Chain · ' + m[1]; }],

    /* читаемый экспорт (TXT/MD/HTML/DOCX): окно выбора, итоги, журнал */
    [/^Экспорт данных \((TXT|MD|HTML|DOCX|XLSX)\)$/, function (m) { return 'Export data (' + m[1] + ')'; }],
    [/^Отметьте записи, которые нужно включить в файл (TXT|MD|HTML|DOCX|XLSX)\.$/,
      function (m) { return 'Tick the records to include in the ' + m[1] + ' file.'; }],
    [/^заметок: (\d+), таблиц: (\d+), цепочек: (\d+), паутин: (\d+)$/,
      function (m) {
        return 'notes: ' + m[1] + ', tables: ' + m[2] + ', chains: ' + m[3] + ', webs: ' + m[4];
      }],
    [/^(TXT|MD|HTML|DOCX|XLSX), заметок: (\d+), таблиц: (\d+), цепочек: (\d+), паутин: (\d+)(.*)$/,
      function (m) {
        return m[1] + ', notes: ' + m[2] + ', tables: ' + m[3] + ', chains: ' + m[4] +
          ', webs: ' + m[5] + tr(m[6], 1);
      }],
    [/^Экспортировано \((TXT|MD|HTML|DOCX|XLSX), (.+)\) в папку Download\/NoteClean\.$/,
      function (m) { return 'Exported (' + m[1] + ', ' + tr(m[2], 1) + ') to the Download/NoteClean folder.'; }],
    [/^Экспортировано \((TXT|MD|HTML|DOCX|XLSX), (.+)\) в папку data\/exports\.$/,
      function (m) { return 'Exported (' + m[1] + ', ' + tr(m[2], 1) + ') to the data/exports folder.'; }],

    /* таблицы: экспорт в Excel и вставка */
    [/^Листов в файле: (\d+)$/, function (m) { return 'Sheets in the file: ' + m[1]; }],
    [/^Формул заменено значениями: (\d+)$/, function (m) { return 'Formulas replaced with values: ' + m[1]; }],
    [/^Вставлено ячеек: (\d+) × (\d+)$/, function (m) { return 'Cells pasted: ' + m[1] + ' × ' + m[2]; }],
    [/^Экспорт таблиц в Excel: (\d+)( \(с паролем\))?$/, function (m) { return 'Tables exported to Excel: ' + m[1] + (m[2] ? ' (with a password)' : ''); }],
    [/^Не помещается в Excel: (.+)$/, function (m) { return 'Does not fit into Excel: ' + m[1]; }],

    /* .ncdata: счётчики, итоги, журнал */
    [/^Выбрано: (\d+) из (\d+)$/, function (m) { return 'Selected: ' + m[1] + ' of ' + m[2]; }],
    [/^узлов: (\d+)$/, function (m) { return 'nodes: ' + m[1]; }],
    [/^заметки: (\d+), таблицы: (\d+), цепочки: (\d+), паутины: (\d+), узлы: (\d+), связи: (\d+)$/,
      function (m) {
        return 'notes: ' + m[1] + ', tables: ' + m[2] + ', chains: ' + m[3] +
          ', webs: ' + m[4] + ', nodes: ' + m[5] + ', links: ' + m[6];
      }],
    [/^заметки=(\d+), таблицы=(\d+), цепочки=(\d+), паутины=(\d+), узлы=(\d+), связи=(\d+)$/,
      function (m) {
        return 'notes=' + m[1] + ', tables=' + m[2] + ', chains=' + m[3] +
          ', webs=' + m[4] + ', nodes=' + m[5] + ', links=' + m[6];
      }],
    [/^Экспортировано \((.+)\) в папку Download\/NoteClean\.$/,
      function (m) { return 'Exported (' + tr(m[1], 1) + ') to Download/NoteClean.'; }],
    [/^Экспортировано \((.+)\) в папку data\/exports\.$/,
      function (m) { return 'Exported (' + tr(m[1], 1) + ') to data/exports.'; }],
    [/^Импортировано \((.+)\)\.$/, function (m) { return 'Imported (' + tr(m[1], 1) + ').'; }],
    [/^Экспорт данных: (.+)$/, function (m) { return 'Data export: ' + tr(m[1], 1); }],
    [/^Импорт данных: (.+)$/, function (m) { return 'Data import: ' + tr(m[1], 1); }]
  ];

  /* ==================== движок ==================== */
  function norm(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function units(s) {
    return String(s)
      .replace(/(\d+)\s*мин/g, '$1 min')
      .replace(/(\d+)\s*ч(?!\p{L})/gu, '$1 h')
      .replace(/(\d+)\s*сек/g, '$1 s')
      .replace(/(\d+)\s*с(?!\p{L})/gu, '$1 s');
  }

  function tr(s, depth) {
    depth = depth || 0;
    var key = norm(s);
    if (!key) return key;
    if (Object.prototype.hasOwnProperty.call(EN, key)) return EN[key];
    if (depth < 4) {
      for (var i = 0; i < RULES.length; i++) {
        var m = key.match(RULES[i][0]);
        if (m) {
          var out = RULES[i][1](m);
          if (typeof out === 'string') return out;
        }
      }
    }
    return key;
  }

  I.t = function (ru) { return I.lang === 'en' ? tr(ru) : norm(ru); };
  I.tr = tr;
  I._dict = EN;  /* для tools/check.mjs */

  var SKIP_TEXT = '#note-title, #note-body, #note-md, #note-cards, #note-fields, textarea, input, #tag-list, [data-nc-notr]';
  var SKIP_ATTR = '#note-md, #note-cards, #tag-list, [data-nc-notr]';
  var ATTRS = ['placeholder', 'title', 'aria-label', 'data-short'];

  var textSrc = new WeakMap();
  var textOut = new WeakMap();
  var attrState = new WeakMap();

  function attrTr(el, a, key) {
    /* «Заголовок» — это и подпись поля заметки (Title), и кнопка
     * форматирования (Heading): различаем по контексту. */
    if (a === 'title' && el.getAttribute && el.getAttribute('data-fmt') === 'heading') return 'Heading';
    if (a === 'placeholder' && el.id === 'note-title') return 'Title';
    return tr(key);
  }

  function rebuild(src, out) {
    var lead = (src.match(/^\s*/) || [''])[0];
    var trail = (src.match(/\s*$/) || [''])[0];
    return lead + out + trail;
  }

  function translateText(src) {
    var key = norm(src);
    if (!key) return null;
    var out = tr(key);
    if (out !== key) return rebuild(src, out);
    /* многострочный лог: переводим построчно, структуру сохраняем */
    if (src.indexOf('\n') >= 0) {
      var lines = src.split('\n');
      var changed = false;
      for (var i = 0; i < lines.length; i++) {
        var lk = norm(lines[i]);
        if (!lk) continue;
        var lo = tr(lk);
        if (lo !== lk) {
          lines[i] = lines[i].replace(lk, lo);
          changed = true;
        }
      }
      if (changed) return lines.join('\n');
    }
    return null;
  }

  function processTextNode(n) {
    var raw = n.nodeValue || '';
    var p = n.parentElement;
    if (!p || (p.closest && p.closest(SKIP_TEXT))) return;
    var prev = textOut.get(n);
    var src = (textSrc.has(n) && prev !== undefined && raw === prev) ? textSrc.get(n) : raw;
    if (!norm(src)) {
      textSrc.set(n, raw); textOut.set(n, raw);
      return;
    }
    var val = I.lang === 'en' ? translateText(src) : null;
    if (val === null) val = src;
    textSrc.set(n, src);
    textOut.set(n, val);
    if (raw !== val) n.nodeValue = val;
  }

  function processAttr(el) {
    if (!el || !el.getAttribute) return;
    if (el.closest && el.closest(SKIP_ATTR)) return;
    var st = attrState.get(el);
    if (!st) { st = { src: {}, out: {} }; attrState.set(el, st); }
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      var raw = el.getAttribute(a);
      if (raw === null) continue;
      var prev = st.out[a];
      var src = (Object.prototype.hasOwnProperty.call(st.src, a) && prev !== undefined && raw === prev) ? st.src[a] : raw;
      var key = norm(src);
      if (!key) { st.src[a] = raw; st.out[a] = raw; continue; }
      var out = I.lang === 'en' ? attrTr(el, a, key) : key;
      var val = out === key ? src : rebuild(src, out);
      st.src[a] = src; st.out[a] = val;
      if (raw !== val) el.setAttribute(a, val);
    }
  }

  function pass() {
    if (!global.document || !global.document.body) return;
    var tw = global.document.createTreeWalker(global.document.body, 4 /* SHOW_TEXT */, null);
    var n;
    while ((n = tw.nextNode())) processTextNode(n);
    var els = global.document.body.querySelectorAll('[placeholder],[title],[aria-label],[data-short]');
    for (var i = 0; i < els.length; i++) processAttr(els[i]);
  }

  I.apply = function (lang) {
    I.lang = lang === 'en' ? 'en' : 'ru';
    try { global.localStorage.setItem('nc.lang', I.lang); } catch (e) { /* ignore */ }
    pass();
    try { global.document.documentElement.lang = I.lang; } catch (e) { /* ignore */ }
    return I.lang;
  };

  I.init = function () {
    var lang = 'ru';
    /* сохранённый выбор, иначе язык системы: русский для ru/uk/be/kk, английский для остальных */
    var sys = String((global.navigator && global.navigator.language) || 'ru').toLowerCase();
    var def = /^(ru|uk|be|kk)\b/.test(sys) ? 'ru' : 'en';
    try { lang = global.localStorage.getItem('nc.lang') || def; } catch (e) { lang = def; }
    I.apply(lang);
    /* динамические обновления (журнал, статусы, модалки, тосты) */
    if (global.document && global.document.body && typeof global.MutationObserver === 'function') {
      try {
        if (I._obs) I._obs.disconnect();
        I._obs = new global.MutationObserver(function () {
          if (I._pending) return;
          I._pending = true;
          var run = function () { I._pending = false; pass(); };
          if (typeof global.Promise === 'function') global.Promise.resolve().then(run);
          else run();
        });
        I._obs.observe(global.document.body, {
          childList: true, subtree: true, characterData: true,
          attributes: true, attributeFilter: ATTRS
        });
      } catch (e) { /* ignore */ }
    }
  };

  if (global.document && global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', I.init);
  } else if (global.document) I.init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
