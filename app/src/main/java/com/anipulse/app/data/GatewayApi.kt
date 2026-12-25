package com.anipulse.app.data

/**
 * Композитный интерфейс собственных эндпоинтов шлюза AniPulse (не прокси).
 * Доменные контракты и DTO вынесены в каталог `data/gateway/`.
 */
interface GatewayApi :
    AuthGatewayApi,
    SystemGatewayApi,
    SyncGatewayApi,
    MediaGatewayApi,
    SocialGatewayApi,
    WatchPartyGatewayApi,
    SupporterPlusGatewayApi,
    AdminGatewayApi
