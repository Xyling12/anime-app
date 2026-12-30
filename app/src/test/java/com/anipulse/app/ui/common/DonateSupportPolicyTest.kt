package com.anipulse.app.ui.common

import com.anipulse.app.BuildConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

// Проверяем точный адрес независимо от реализации Api. В изолированной QA-сборке
// даже ссылки оплаты должны оставаться на локальном стенде.
internal val expectedSupportOrigin = when (BuildConfig.APPLICATION_ID) {
    "com.anipulse.app.qa" -> "https://localhost:18443"
    "com.anipulse.app" -> "https://anipulsetv.ru"
    else -> error("Неизвестный пакет приложения")
}

class DonateSupportPolicyTest {

    @Test
    fun thresholdsMatchWebAndServerContract() {
        assertEquals(10, MIN_DONATE_RUB)
        assertEquals(50, KEEPER_THRESHOLD_RUB)
        assertEquals(0, supporterDaysForAmount(0))
        assertEquals(0, supporterDaysForAmount(9))
        assertEquals(0, supporterDaysForAmount(10))
        assertEquals(0, supporterDaysForAmount(49))
        assertEquals(8, supporterDaysForAmount(50))
        assertEquals(30, supporterDaysForAmount(199))
    }

    @Test
    fun keeperDurationFollowsGatewayBetweenPresetsAndNeverDecreases() {
        assertEquals(listOf(199, 499, 899, 1490), PRESET_AMOUNTS)
        val examples = listOf(
            50 to 8, 100 to 15, 198 to 30, 199 to 30, 200 to 30,
            250 to 40, 350 to 60, 498 to 90, 499 to 90, 500 to 90,
            519 to 95, 559 to 104, 599 to 113, 699 to 135,
            898 to 180, 899 to 180, 900 to 180, 1000 to 212, 1200 to 274,
            1488 to 364, 1489 to 365, 1490 to 365, 1491 to 365, 50_000 to 365,
        )
        for ((amount, days) in examples) {
            assertEquals("$amount ₽", days, supporterDaysForAmount(amount))
            for (signedIn in listOf(false, true)) {
                assertTrue("$amount ₽", supportAmountHint(amount, signedIn).contains(" $days дн."))
            }
        }
        var previous = 0
        for (amount in 0..50_000) {
            val days = supporterDaysForAmount(amount)
            assertTrue("$amount ₽", days in previous..365)
            previous = days
        }
        assertEquals(0, supporterDaysForAmount(Int.MIN_VALUE))
        assertEquals(365, supporterDaysForAmount(Int.MAX_VALUE))
    }

    @Test
    fun supportAmountHintCovers10_49_50_199ForGuestAndSignedInParityWithWeb() {
        val invalidNull = supportAmountHint(null, isSignedIn = true)
        assertTrue(invalidNull.contains("10"))
        assertTrue(invalidNull.contains("50"))

        val invalidLow = supportAmountHint(9, isSignedIn = false)
        assertTrue(invalidLow.contains("10"))
        assertTrue(invalidLow.contains("50"))

        // 10 ₽ и 49 ₽: ни гостю, ни авторизованному пользователю не обещаем статус «Хранитель».
        for (smallAmount in listOf(10, 49)) {
            for (signedIn in listOf(false, true)) {
                val hint = supportAmountHint(smallAmount, isSignedIn = signedIn)
                assertTrue("Expected no-keeper disclaimer for $smallAmount (signedIn=$signedIn)", hint.contains("без начисления статуса"))
                assertTrue("Expected 50 RUB threshold mention for $smallAmount", hint.contains("50 ₽"))
            }
        }

        // 50 ₽ -> 8 дн., 199 ₽ -> 30 дн. (отдельные формулировки для гостя и аккаунта).
        for ((sum, expectedDays) in listOf(50 to 8, 199 to 30)) {
            val guestHint = supportAmountHint(sum, isSignedIn = false)
            assertTrue("Expected $expectedDays дн. for guest $sum", guestHint.contains("$expectedDays дн."))
            assertTrue("Expected guest warning for $sum", guestHint.contains("без входа"))
            assertTrue("Expected anonymous notice for $sum", guestHint.contains("анонимно"))

            val signedHint = supportAmountHint(sum, isSignedIn = true)
            assertTrue("Expected $expectedDays дн. for signed-in $sum", signedHint.contains("$expectedDays дн."))
            assertTrue("Expected no-autopay note for signed-in $sum", signedHint.contains("без автосписаний"))
            assertFalse("Signed-in hint for $sum must not mention anonymous payment", signedHint.contains("анонимно"))
        }
    }

    @Test
    fun resolveSupportDialogPolicyBlocksAllExternalPaymentsAndTelemetryInRuStoreFlavor() {
        for (isTv in listOf(false, true)) {
            for (isSupporter in listOf(false, true)) {
                for (hasCallback in listOf(false, true)) {
                    val policy = resolveSupportDialogPolicy(
                        enableOta = false,
                        isSupporter = isSupporter,
                        isTv = isTv,
                        hasUpdateCallback = hasCallback,
                    )
                    assertFalse(policy.allowExternalPayment)
                    assertEquals(SupportPaymentSurface.NONE, policy.paymentSurface)
                    assertFalse(policy.showServerGoal)
                    assertFalse(policy.showPresetAmounts)
                    assertFalse(policy.showCustomAmountInput)
                    assertFalse(policy.showDirectCardAndWalletButtons)
                    assertFalse(policy.showDirectWalletFallback)
                    assertFalse(policy.showTvQrCode)
                    assertFalse(policy.showKeeperPerksMarketing)
                    assertFalse(policy.allowFunnelTelemetry)
                    assertEquals("Статус «Хранитель»", policy.title)
                    assertEquals(isSupporter, policy.allowFramePicker)
                    assertEquals(isSupporter && hasCallback, policy.allowHideNameToggle)
                }
            }
        }
    }

    @Test
    fun resolveSupportDialogPolicyEnablesDirectMobileAndTvQrInDirectFlavor() {
        val mobileGuest = resolveSupportDialogPolicy(
            enableOta = true,
            isSupporter = false,
            isTv = false,
            hasUpdateCallback = false,
        )
        assertTrue(mobileGuest.allowExternalPayment)
        assertEquals(SupportPaymentSurface.DIRECT_YOOMONEY, mobileGuest.paymentSurface)
        assertTrue(mobileGuest.showServerGoal)
        assertTrue(mobileGuest.showPresetAmounts)
        assertTrue(mobileGuest.showCustomAmountInput)
        assertTrue(mobileGuest.showDirectCardAndWalletButtons)
        assertTrue(mobileGuest.showDirectWalletFallback)
        assertFalse(mobileGuest.showTvQrCode)
        assertTrue(mobileGuest.allowFunnelTelemetry)
        assertEquals("Поддержать AniPulse", mobileGuest.title)

        val tvSupporter = resolveSupportDialogPolicy(
            enableOta = true,
            isSupporter = true,
            isTv = true,
            hasUpdateCallback = true,
        )
        assertTrue(tvSupporter.allowExternalPayment)
        assertEquals(SupportPaymentSurface.TV_QR, tvSupporter.paymentSurface)
        assertTrue(tvSupporter.showTvQrCode)
        assertFalse(tvSupporter.showCustomAmountInput)
        assertFalse(tvSupporter.showDirectCardAndWalletButtons)
        assertFalse(tvSupporter.showDirectWalletFallback)
        assertTrue(tvSupporter.allowFunnelTelemetry)
        assertEquals("Статус «Хранитель»", tvSupporter.title)

        // Политика текущей сборки (Direct vs RuStore) обязана совпадать с BuildConfig.ENABLE_OTA.
        val currentFlavorPolicy = resolveSupportDialogPolicy(
            isSupporter = false,
            isTv = false,
            hasUpdateCallback = false,
        )
        assertEquals(BuildConfig.ENABLE_OTA, currentFlavorPolicy.allowExternalPayment)
        assertEquals(BuildConfig.ENABLE_OTA, isExternalSupportPaymentAllowed(BuildConfig.ENABLE_OTA))
    }

    @Test
    fun guardedUrlsAndFunnelEventsEnforceFlavorPolicyAndTvGuestChannel() {
        // В RuStore (enableOta = false) внешние ссылки, QR и события воронки строго запрещены.
        assertNull(
            buildAllowedYooMoneyQuickpayUrl(
                enableOta = false,
                amountRub = 499,
                userId = 42L,
                channel = "android_direct",
            ),
        )
        assertNull(buildAllowedTvSupportQrUrl(enableOta = false, amountRub = 499, userId = 0L, plan = "plus3m"))
        assertNull(
            buildDonateFunnelEventJson(
                enableOta = false,
                event = "form_impression",
                channel = "android_direct",
                placement = "dialog",
            ),
        )

        // В Direct (enableOta = true): ТВ QR несёт явный src=tv даже для гостя без uid.
        val guestTvQr = buildAllowedTvSupportQrUrl(enableOta = true, amountRub = 499, userId = 0L, plan = "plus3m")
        assertNotNull(guestTvQr)
        assertEquals("$expectedSupportOrigin/support?sum=499&plan=plus3m&src=tv", guestTvQr)

        val authedTvQr = buildAllowedTvSupportQrUrl(enableOta = true, amountRub = 199, userId = 77L, plan = "plus1m")
        assertEquals("$expectedSupportOrigin/support?sum=199&plan=plus1m&src=tv&uid=77", authedTvQr)

        // Direct checkout URL пробрасывает src, pl, intent, vid, sel по контракту server/donate-funnel.js.
        val payUrl = buildAllowedYooMoneyQuickpayUrl(
            enableOta = true,
            amountRub = 199,
            userId = 42L,
            paymentType = "AC",
            plan = "plus1m",
            channel = "android_direct",
            placement = "dialog",
            intentId = "i_a1b2c3d4e5f6",
            viewerId = "av_0123456789abcdef01234567",
            selectionSource = "preset",
        )
        assertEquals(
            "$expectedSupportOrigin/alapi/donate/pay?sum=199&type=AC&plan=plus1m&uid=42&src=android_direct&pl=dialog&intent=i_a1b2c3d4e5f6&vid=av_0123456789abcdef01234567&sel=preset",
            payUrl,
        )

        val eventJson = buildDonateFunnelEventJson(
            enableOta = true,
            event = "amount_select",
            channel = "android_direct",
            placement = "dialog",
            amountRub = 499,
            selectionSource = "default",
            viewerId = "av_0123456789abcdef01234567",
            intentId = "i_a1b2c3d4e5f6",
        )
        assertEquals(
            "{\"event\":\"amount_select\",\"channel\":\"android_direct\",\"placement\":\"dialog\",\"amountRub\":499,\"selectionSource\":\"default\",\"viewerId\":\"av_0123456789abcdef01234567\",\"intentId\":\"i_a1b2c3d4e5f6\"}",
            eventJson,
        )
    }

    @Test
    fun donateSupportDialogUsesCentralPolicyHelperInsteadOfRawEnableOta() {
        val candidates = listOf(
            File("src/main/java/com/anipulse/app/ui/common/DonateSupportDialog.kt"),
            File("app/src/main/java/com/anipulse/app/ui/common/DonateSupportDialog.kt"),
        )
        val dialogFile = candidates.firstOrNull { it.exists() }
        assertNotNull("DonateSupportDialog.kt must be locatable for policy guardrail check", dialogFile)
        val src = dialogFile!!.readText()
        assertTrue(src.contains("resolveSupportDialogPolicy("))
        assertTrue(src.contains("policy.allowExternalPayment"))
        assertTrue(src.contains("buildAllowedYooMoneyQuickpayUrl("))
        assertTrue(src.contains("buildAllowedTvSupportQrUrl("))
        assertFalse(
            "DonateSupportDialog must not bypass policy helper with raw `val isDirect = BuildConfig.ENABLE_OTA`",
            src.contains("val isDirect = BuildConfig.ENABLE_OTA"),
        )
    }
}
