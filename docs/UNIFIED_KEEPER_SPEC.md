# Спецификация единого срочного статуса «Хранитель» AniPulse

Канонический контракт миграции экосистемы **AniPulse** с двухконтурной схемы (`AniPulse Plus` / `PULSE+` + `Хранитель` / `Старший Хранитель`) на **единый срочный статус «Хранитель»** за добровольную поддержку серверов.

Первоначальная спецификация от 21 декабря 2026 года. Расчёт срока уточнён 30 декабря. Состояние внедрения см. в [очереди стабилизации](STABILIZATION.md).


---

## 1. Продуктовая модель (1 статус вместо 2)

1. **Единственное название статуса во всей экосистеме — «Хранитель».**
   - Из всех пользовательских интерфейсов, писем, уведомлений, ответов API, тегов Telegram и карточек убираются: `AniPulse Plus`, `PULSE+`, `Старший Хранитель`, две вкладки на экране оплаты, двойные бейджи и комбинированный тег `PULSE+ Хранитель`.
   - Подача строго как **добровольная поддержка проекта и серверов** без автосписаний и без платного закрытия основного просмотра (`1080p`, озвучки, базовый функционал плеера и каталога остаются бесплатными и без рекламы).
2. **Способ получения и сроки**
   - Поддержка от 10 ₽. Для статуса нужен действующий аккаунт и от 50 ₽ за одну операцию. Два перевода по 25 ₽ не дают статус. Войдите перед оплатой или проверьте аккаунт из QR-кода ТВ.
   - Считаем в целых копейках. До 199 ₽ включительно округляем `сумма × 30 / 19900` до ближайших суток, половину вверх. Например, за 50 ₽ начисляется 8 суток, за 100 ₽ — 15, за 199 ₽ — 30.
   - Далее равномерно распределяем дни между соседними точками шкалы. 199 ₽ дают 30 суток, 499 ₽ — 90, 899 ₽ — 180, 1490 ₽ — 365. Округление одинаково для любой суммы. За 500 ₽ начисляется 90 суток, за 699 ₽ — 135, за 900 ₽ — 180, за 1491 ₽ — 365. Предел 365 суток на перевод. Из-за округления он достигается уже при 1488,41 ₽.
   - При подтверждённой сумме списания учитываем её до комиссии. Если известна только зачисленная сумма, используем её. Метка тарифа при подтверждении от 189, 475, 855 или 1415 ₽ соответственно гарантирует как минимум его полный срок. Без такой метки действует обычная шкала. Повторное уведомление по тому же `operation_id` дни не добавляет.
   - Одна единица срока равна 24 часам. Новое окончание равно `max(момент подтверждения, текущее окончание) + дни × 86 400 000 мс`. Остаток сохраняется и при нескольких годовых платежах. Льготные пять дней сохраняют только счётчик продлений. `plusMonths` не показывает фактически прошедший стаж. Ранее оплаченные сроки не пересчитываем.
3. **Пробный доступ (3 дня бесплатно):**
   - Автоматически выдаётся 1 раз на аккаунт за 7 дней стрика просмотра (`plusTrialUsed = true`).
   - Открывает оформление и расширенные инструменты на 3 дня.
   - **Не** выводит аккаунт на доску Хранителей на Главной и **не** выдаёт нативный тег `Хранитель` в `@anipulsetv`.
4. **Полный набор возможностей внутри единого «Хранителя»:**
   - Оформление: `OLED Black` и цветовые палитры, обложка/баннер профиля, анимированные рамки аватара (включая сезонную «Зимний кристалл»).
   - Плеер и библиотека: импорт коллекции с Shikimori, ночной цветокор, закладки моментов, пакетная загрузка сезона (Android/TV).
   - Сообщество и аналитика: «Смотреть вместе» (друзья входят бесплатно), до 3 семейных профилей, годовая тепловая карта и сторис-итоги `9:16`, до 10 своих подборок, голосование `×3`.
   - Статус и Telegram: бейдж **«Хранитель»** рядом с ником, **доска Хранителей на Главной** (если не включено скрытие имени), нативный тег **`Хранитель`** в чате `@anipulsetv`, личные пуши о новых сериях в выбранной озвучке и мягкое напоминание в ЛС за 3 дня до конца срока.
   - `100%` совместимость с политиками RuStore / Яндекс ТВ: только добровольная поддержка и косметические/удобные бонусы.

---

## 2. Контракт полного снятия по окончании срока (`nowMs >= until`)

Вечный статус больше не выдаётся: `patronPermanent` считается устаревшим полем (на прод-базе на `21.12.2026` уже `0` аккаунтов с `patronPermanent: true` и `14` активных со сроком — миграция проходит без потерь и без ручного отзыва).

### Единая формула состояния (`server/donate.js`)
```js
const effectiveUntil = Math.max(Number(user.plusUntil) || 0, Number(user.supporterUntil) || 0);
const isActive = Boolean(user && !banned && !user.patronRevoked && effectiveUntil > nowMs);
const isPaidActive = isActive && isPaidKeeper(user, nowMs);
```
Где `isPaidKeeper(user, nowMs)` истинно, если статус подтверждён оплатой или ручной выдачей (а не является чистым 3-дневным авто-триалом: `Number(user.plusMonthsStreak) > 0 || Number(user.supporterUntil) > nowMs || Boolean(user.paidKeeper)` — финальное имя флага проверяется в тестах Волны 1).

### Поведение при активном и истёкшем сроке

| Поверхность / поле | Активный оплаченный `Хранитель` | Пробный триал (3 дня) | Срок истёк (`nowMs >= effectiveUntil`) |
|---|---|---|---|
| `active` / `plusActive` / `patronActive` | `true` / `true` / `true` | `true` / `true` / `false` | `false` / `false` / `false` |
| `tier` / `patronTier` | `'keeper'` / `'keeper'` | `'keeper'` / `null` | `null` / `null` |
| `until` / `plusUntil` | `effectiveUntil` | `effectiveUntil` | `null` / `null` |
| `frame` | выбранная (или `DEFAULT_FRAME`) | выбранная (или `DEFAULT_FRAME`) | `'none'` |
| `accentTheme` | выбранная (или `'default'`) | выбранная (или `'default'`) | `'default'` |
| `banner` / `bannerRev` | выбранная / ревизия | выбранная / ревизия | `'none'` / `0` |
| Доска Хранителей на Главной | показывается (если `!hideName`) | **не показывается** | **исчезает** |
| Тег в `@anipulsetv` (`tgTag`) | `'Хранитель'` | `''` | `''` (бот вызывает `setChatMemberTag(..., tag="")`) |
| Личные ТГ-пуши по озвучкам | включены (если `tgPushEnabled`) | по флагу пользователя | остановлены (`watchingAnimeIds: []`) |
| Расширенные фишки (Watch Party, профили, импорт, подборки, голос ×3, пакетная загрузка) | доступны | доступны | закрыты (переход к продлению) |
| Пользовательские данные (профили, моменты, подборки, выбранная рамка/тема) | доступны | доступны | **не удаляются**, сохраняются до продления |

### Льготное окно `GRACE_MS` (5 дней)
- 5-дневный `GRACE_MS` сохраняет **исключительно счётчик стажа `plusMonthsStreak`** при продлении после окончания срока.
- Права, бейдж, оформление, доска на Главной, тег в Telegram и личные пуши **не продлеваются** ни на минуту после `effectiveUntil`.

---

## 3. Обратная совместимость и ограничения безопасности

1. **Имена JSON-полей API не ломаем.** `/alapi/auth/me`, `/alapi/donate/config`, `/alapi/profile/supporter`, `/alapi/internal/tg/sync-state`, `/alapi/internal/tg/user-card` сохраняют поля `active`, `plusActive`, `patronActive`, `until`, `plusUntil`, `tier`, `patronTier`, `plusMonths`, `plusGrace`, `plusTrialUsed`, `accentTheme`, `banner`, `bannerRev`, `tgTag` — чтобы старые клиенты `1.2.1–1.2.6` продолжали работать без ошибок парсинга.
2. **Маршрут `/plus` остаётся рабочим.** На вебе `/plus` открывает «Кабинет Хранителя» и сохраняет все query-параметры (`?tab=style`, `?tab=telegram`, `?tab=analytics`, `?tab=vote`) — 0 ошибок `404` по старым ссылкам из писем, бота, приложения и поискового индекса.
3. **Метки платежей ЮMoney:** сохраняем обратную совместимость парсинга старых меток (`ap_<uid>`, `ap_<uid>_don`, `ap_<uid>_plus1m`, `ap_<uid>_plus3m`, `ap_<uid>_plus1y`); для новых платежей все суммы начисляют единый срочный статус «Хранитель».
4. **Защищённые файлы Android не трогаем:** `app/build.gradle.kts`, `SettingsStore.kt`, `AppDatabase.kt`, `DatabaseKey.kt`, `AppIntegrity.kt`, `AnimeLibApp.kt`, `MainActivity.kt`, `network_security_config.xml`, `AndroidManifest.xml`, `proguard-rules.pro`.

---

## 4. План реализации по 4 волнам и реестр файлов

### Волна 1 — API-шлюз (`anime-app/server`)
- `server/donate.js` — единая формула срока (`isActive`, `isPaidActive`), отключение выдачи `patronPermanent`, единый `tier = 'keeper'`, единый `tgTag = 'Хранитель'` (только для оплаченных, `''` для триала и истёкших), полное обнуление `frame`/`accentTheme`/`banner`/`until`/`patronActive` при `nowMs >= effectiveUntil`.
- `server/gateway.js` — тексты уведомлений, напоминаний, ответов админки, `internal/tg/sync-state` (остановка `watchingAnimeIds` и `tag=''` при истечении, `weeklyNewMembers` без триалов), триал 7-дневного стрика.
- `server/watch-party.js`, `server/wave3.js` — тексты ошибок/подсказок без `PULSE+` и `AniPulse Plus`.
- Тесты и QA-инструменты: `server/tests/donate.test.js`, `server/tests/plus-and-tg.test.js`, `server/tests/wave3.test.js`, `scripts/qa-sandbox-gateway.mjs`, `scripts/qa-canary.mjs`.
- Для проверки запустить `node --test "server/tests/*.test.js"` и `node --test scripts/qa-keeper-contract.test.mjs`. Проверить сроки для тарифов и свободной суммы, пробный период без доски и тега, снятие статуса при `nowMs >= effectiveUntil`, продление в пятидневном окне.

### Волна 2 — Web (`anipulse-web`)
- `src/app/support/SupportClient.tsx`, `src/app/support/page.tsx` и `src/lib/donate-policy.ts` показывают дни до оплаты. Для вошедшего пользователя видна ожидаемая дата окончания с учётом остатка. Для гостя показываем условие входа. Возврат из платёжной формы сам по себе не подтверждает оплату.
- `src/components/SupporterBadge.tsx` — один значок `Хранитель` (опционально со стажем `· Nм`, без `PULSE+` и `Старший Хранитель`).
- `src/components/DonateCard.tsx`, `src/components/DonateMilestoneModal.tsx` — доска «Хранители AniPulse» без отдельного ранга `Старший Хранитель`.
- `src/app/plus/PlusHubClient.tsx`, `src/app/plus/page.tsx` — «Кабинет Хранителя» (маршрут `/plus` и query-вкладки сохранены).
- `src/components/PlusAppearanceEditor.tsx`, `src/components/PlusProfilePanels.tsx`, `src/components/Wave3ProfilePanels.tsx`, `src/components/AdminSupporterCard.tsx`, `src/components/WatchPartyPanel.tsx`, `src/components/NavBar.tsx`, `src/components/AchievementsShowcase.tsx`.
- `src/app/profile/ProfileClient.tsx`, `src/app/watch/[id]/[ep]/Player.tsx`, `src/app/anime/[id]/TitleClient.tsx`, `src/app/terms/page.tsx`, `src/app/llms.txt/route.ts`, `src/app/llms-full.txt/route.ts`.
- `src/lib/donate.ts`, `src/lib/wave3.ts`, `src/lib/types.ts`.
- Playwright: `e2e/01-layout-matrix.spec.ts`, `e2e/03-player-watchparty-moments.spec.ts`, `e2e/05-plus-support-wave3.spec.ts`.
- **Критерий приёмки:** `pnpm run check` (`0` ошибок/варнингов), `pnpm run build`, Playwright 5 экранов × 3 темы — `0` падений; на `/support` нет двух вкладок и нет упоминаний `PULSE+` / `AniPulse Plus` / `Старший Хранитель`.

### Волна 3 — Android / Android TV (`anime-app/app`)
- `ui/common/DonateHelpers.kt`, `ui/common/DonateSupportDialog.kt` должны повторять шкалу из раздела 1, в том числе для свободной суммы. Проверить отправку TV QR и отсутствие внешней оплаты в магазинных сборках.
- `ui/profile/ProfileScreen.kt`, `ui/profile/PlusHubScreen.kt`, `ui/profile/PlusProfileCards.kt`, `ui/profile/Wave3ProfileCards.kt`.
- `ui/home/HomeScreen.kt`, `ui/player/PlayerScreen.kt`, `ui/player/WatchPartyDialog.kt`, `ui/title/EpisodeDownloadsDialog.kt`, `ui/common/AchievementsShowcase.kt`, `ui/AnimeLibRoot.kt`, `data/GatewayApi.kt`.
- `scripts/android_qa_runner.py` — обновлённые подписи кнопок/проверок для BlueStacks и Android TV.
- **Критерий приёмки:** `./gradlew testDirectDebugUnitTest testRustoreDebugUnitTest assembleDirectDebug` + `.\gradlew.bat --stop`, прогон `android_qa_runner.py` на смартфоне и планшете (`0` крашей/ANR в `logcat`).

### Волна 4 — Telegram-бот (`AnimuPuls_TG`), охранный конвейер и выкатка
- `bot/plus_bridge.py` — единый текст статуса/тега `Хранитель`, PNG-визитка `/card` с одним бейджем `Хранитель`, автоматическое снятие тега при пустом `tag` (`setChatMemberTag(..., "")`), напоминание за 3 дня с кнопкой «Продлить статус Хранителя», воскресная благодарность «Новые Хранители недели».
- `bot/handlers/start.py`, `bot/handlers/callbacks.py`, `bot/handlers/help_cmd.py`, `bot/handlers/subscriptions.py`, `bot/telegram_client.py`, `bot/main.py`.
- `tests/test_plus_bridge.py`, `tests/test_telegram_profile_and_rules_script.py`, `scripts/local_bot_check.py`, `docs/BOT_UX_SPEC.md`.
- **Охранный гейт:** подключить `scripts\check-keeper-brand.ps1 -Strict` в `anime-app/scripts/preflight.ps1` (в строгом режиме — `0` остаточных вхождений `PULSE+` / `AniPulse Plus` / `Старший Хранитель` / `patronPermanent = true`).
- **Последовательная проверка и выкатка:**
  1. `powershell -ExecutionPolicy Bypass -File scripts\preflight.ps1 -RunSecurity -RunTests` (`0` ошибок).
  2. `powershell -ExecutionPolicy Bypass -File scripts\global-qa.ps1` (`0` проваленных слоёв).
  3. Выкатка Москва шлюз (`donate.js`, `gateway.js`, `watch-party.js`, `wave3.js`) -> Web Docker (`git push master`) -> NL бот (`AnimuPuls_TG/scripts/deploy_nl_vps.ps1`) -> `check-deploy-drift.sh` (`0` расхождений).
  4. Подготовка и проверка `1.2.7 (43)` на BlueStacks и физическом Android TV.
