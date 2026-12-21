# Спецификация единого срочного статуса «Хранитель» AniPulse

Канонический контракт миграции экосистемы **AniPulse** с двухконтурной схемы (`AniPulse Plus` / `PULSE+` + `Хранитель` / `Старший Хранитель`) на **единый срочный статус «Хранитель»** за добровольную поддержку серверов.

Дата утверждения спецификации: **21 декабря 2026**.  
Целевой релиз: **шлюз + сайт + Telegram-бот — сразу после Волн 1–4; Android / Android TV — в `1.2.7 (versionCode = 43)`**.

---

## 1. Продуктовая модель (1 статус вместо 2)

1. **Единственное название статуса во всей экосистеме — «Хранитель».**
   - Из всех пользовательских интерфейсов, писем, уведомлений, ответов API, тегов Telegram и карточек убираются: `AniPulse Plus`, `PULSE+`, `Старший Хранитель`, две вкладки на экране оплаты, двойные бейджи и комбинированный тег `PULSE+ Хранитель`.
   - Подача строго как **добровольная поддержка проекта и серверов** без автосписаний и без платного закрытия основного просмотра (`1080p`, озвучки, базовый функционал плеера и каталога остаются бесплатными и без рекламы).
2. **Способ получения и сроки:**
   - Быстрые суммы: **100 ₽** — 1 мес (`30 дн.`), **270 ₽** — 3 мес (`90 дн.`), **500 ₽** — 5 мес (`150 дн.`), **990 ₽** — 1 год (`365 дн.`).
   - **Своя сумма (от 50 ₽):** дни начисляются пропорционально по `supporterDaysForAmount(amountRub)` (`Math.max(30, Math.min(365, Math.round((amountRub / 100) * 30)))`).
   - Повторное пополнение продлевает текущий срок от `Math.max(nowMs, effectiveUntil)`.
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
- **Критерий приёмки:** новые и обновлённые тесты покрывают оплату `100 / 270 / 500 / 990 / своя сумма`, триал без доски и без ТГ-тега, **полное снятие всех полей/тегов/доски в момент `nowMs >= effectiveUntil`** и сохранение `plusMonthsStreak` при продлении в 5-дневном окне; `node --test "server/tests/*.test.js"` — `0` падений.

### Волна 2 — Web (`anipulse-web`)
- `src/app/support/SupportClient.tsx`, `src/app/support/page.tsx` — единый экран поддержки без двух вкладок (быстрые суммы `100 / 270 / 500 / 990` + своя сумма от `50 ₽`, шкала серверов, одна кнопка ЮMoney/карта РФ, честное описание снятия по окончании срока).
- `src/components/SupporterBadge.tsx` — один значок `Хранитель` (опционально со стажем `· Nм`, без `PULSE+` и `Старший Хранитель`).
- `src/components/DonateCard.tsx`, `src/components/DonateMilestoneModal.tsx` — доска «Хранители AniPulse» без отдельного ранга `Старший Хранитель`.
- `src/app/plus/PlusHubClient.tsx`, `src/app/plus/page.tsx` — «Кабинет Хранителя» (маршрут `/plus` и query-вкладки сохранены).
- `src/components/PlusAppearanceEditor.tsx`, `src/components/PlusProfilePanels.tsx`, `src/components/Wave3ProfilePanels.tsx`, `src/components/AdminSupporterCard.tsx`, `src/components/WatchPartyPanel.tsx`, `src/components/NavBar.tsx`, `src/components/AchievementsShowcase.tsx`.
- `src/app/profile/ProfileClient.tsx`, `src/app/watch/[id]/[ep]/Player.tsx`, `src/app/anime/[id]/TitleClient.tsx`, `src/app/terms/page.tsx`, `src/app/llms.txt/route.ts`, `src/app/llms-full.txt/route.ts`.
- `src/lib/donate.ts`, `src/lib/wave3.ts`, `src/lib/types.ts`.
- Playwright: `e2e/01-layout-matrix.spec.ts`, `e2e/03-player-watchparty-moments.spec.ts`, `e2e/05-plus-support-wave3.spec.ts`.
- **Критерий приёмки:** `pnpm run check` (`0` ошибок/варнингов), `pnpm run build`, Playwright 5 экранов × 3 темы — `0` падений; на `/support` нет двух вкладок и нет упоминаний `PULSE+` / `AniPulse Plus` / `Старший Хранитель`.

### Волна 3 — Android / Android TV (`anime-app/app`)
- `ui/common/DonateSupport.kt` — единое окно поддержки без переключения «Подписка / Донат», быстрые суммы `100 / 270 / 500 / 990` + своя сумма, один бейдж `Хранитель`, TV QR-ссылка.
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
