package com.anipulse.app.ui.title

import com.anipulse.app.data.ContentPolicy
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.shikimori.ShikiFranchiseNode
import com.anipulse.app.data.shikimori.ShikiFranchiseResponse
import com.anipulse.app.data.shikimori.ShikiRelatedNode
import com.anipulse.app.data.shikimori.franchisePosterUrl
import com.anipulse.app.data.shikimori.normalizeRelationLabel
import com.anipulse.app.data.shikimori.posterFor

enum class WatchOrderMode { MAIN, ALL }

data class WatchOrderItem(
    val id: Long,
    val title: String,
    val posterUrl: String,
    val yearLabel: String,
    val roleLabel: String,
    val subtitle: String,
    val isMain: Boolean,
)

data class WatchOrder(
    val main: List<WatchOrderItem> = emptyList(),
    val all: List<WatchOrderItem> = emptyList(),
    val defaultMode: WatchOrderMode = WatchOrderMode.MAIN,
) {
    val isEmpty: Boolean get() = all.isEmpty()
    val hasToggle: Boolean get() = main.size >= 2 && all.size > main.size

    fun itemsFor(mode: WatchOrderMode): List<WatchOrderItem> =
        if (mode == WatchOrderMode.MAIN && main.isNotEmpty()) main else all
}

private val NOISE_KIND_RE = Regex("(?:клип|реклам|промо|\\bpv\\b|\\bcm\\b|music)", RegexOption.IGNORE_CASE)
private val TV_SERIAL_RE = Regex("tv\\s*сериал", RegexOption.IGNORE_CASE)
private val MOVIE_OR_ONA_RE = Regex("фильм|\\bona\\b", RegexOption.IGNORE_CASE)
private val TV_SPECIAL_RE = Regex("tv\\s*спецвыпуск", RegexOption.IGNORE_CASE)
private val MOVIE_RE = Regex("фильм", RegexOption.IGNORE_CASE)
private val SPECIAL_RE = Regex("спецвыпуск", RegexOption.IGNORE_CASE)
private val OVA_RE = Regex("\\bova\\b", RegexOption.IGNORE_CASE)
private val ONA_RE = Regex("\\bona\\b", RegexOption.IGNORE_CASE)

private const val SECONDS_PER_YEAR = 31_536_000L

internal fun shortKindLabel(kind: String?): String {
    val raw = kind?.trim().orEmpty()
    if (raw.isEmpty()) return ""
    val lower = raw.lowercase()
    return when {
        TV_SERIAL_RE.containsMatchIn(raw) || lower == "tv" -> "Сериал"
        MOVIE_RE.containsMatchIn(raw) || lower == "movie" -> "Фильм"
        SPECIAL_RE.containsMatchIn(raw) || lower == "special" || lower == "tv_special" -> "Спецвыпуск"
        OVA_RE.containsMatchIn(raw) || lower == "ova" -> "OVA"
        ONA_RE.containsMatchIn(raw) || lower == "ona" -> "ONA"
        else -> raw
    }
}

private fun formatSubtitle(yearLabel: String, roleLabel: String): String =
    listOf(yearLabel, roleLabel).filter { it.isNotEmpty() }.joinToString(" · ")

private fun computeTopoRanks(ids: Set<Long>, beforeEdges: Set<Pair<Long, Long>>): Map<Long, Int> {
    val adjacency = mutableMapOf<Long, MutableSet<Long>>()
    val inDegree = mutableMapOf<Long, Int>()
    for (id in ids) {
        adjacency[id] = mutableSetOf()
        inDegree[id] = 0
    }
    for ((from, to) in beforeEdges) {
        if (from != to && from in ids && to in ids && !((to to from) in beforeEdges)) {
            if (adjacency[from]!!.add(to)) {
                inDegree[to] = inDegree[to]!! + 1
            }
        }
    }
    val ranks = mutableMapOf<Long, Int>()
    val remaining = ids.toMutableSet()
    var layer = 0
    while (remaining.isNotEmpty()) {
        val ready = remaining.filter { (inDegree[it] ?: 0) == 0 }.sorted()
        if (ready.isEmpty()) {
            // При цикле упорядочиваем оставшиеся узлы по id.
            for (id in remaining.sorted()) {
                ranks[id] = layer++
            }
            break
        }
        for (id in ready) {
            ranks[id] = layer
            remaining.remove(id)
        }
        for (id in ready) {
            for (nxt in adjacency[id].orEmpty()) {
                if (nxt in remaining) {
                    inDegree[nxt] = (inDegree[nxt] ?: 0) - 1
                }
            }
        }
        layer++
    }
    return ranks
}

/**
 * Строит сквозной порядок просмотра из графа `/api/animes/{id}/franchise`.
 * На всех сезонах основной линейки список идентичен, а текущий тайтл подсвечивается.
 */
fun buildWatchOrderFromFranchise(
    response: ShikiFranchiseResponse,
    currentId: Long,
    isAllowed: (Long) -> Boolean = ContentPolicy::allowed,
    posterResolver: (Long, String?) -> String = ::franchisePosterUrl,
): WatchOrder {
    val cleanNodes = response.nodes
        .asSequence()
        .filter { it.id > 0L && isAllowed(it.id) }
        .distinctBy { it.id }
        .filter { it.id == currentId || !NOISE_KIND_RE.containsMatchIn(it.kind.orEmpty()) }
        .toList()

    if (cleanNodes.size < 2) return WatchOrder()

    val nodeById = cleanNodes.associateBy { it.id }
    val validLinks = response.links.filter { it.sourceId in nodeById && it.targetId in nodeById }

    val isRecap = mutableSetOf<Long>()
    val isSpinOff = mutableSetOf<Long>()
    val isSideStory = mutableSetOf<Long>()
    val hasParentStory = mutableSetOf<Long>()
    val isParentTarget = mutableSetOf<Long>()
    val isAltVersion = mutableSetOf<Long>()
    val beforeEdges = mutableSetOf<Pair<Long, Long>>()
    val seqAdj = cleanNodes.associate { it.id to mutableSetOf<Long>() }

    for (link in validLinks) {
        val rel = link.relation?.trim()?.lowercase().orEmpty()
        when (rel) {
            "summary" -> isRecap.add(link.targetId)
            "full_story" -> isRecap.add(link.sourceId)
            "spin_off" -> isSpinOff.add(link.targetId)
            "side_story" -> isSideStory.add(link.targetId)
            "parent_story" -> {
                hasParentStory.add(link.sourceId)
                isParentTarget.add(link.targetId)
            }
            "alternative_version", "alternative_setting" -> {
                isAltVersion.add(link.sourceId)
                isAltVersion.add(link.targetId)
            }
            "sequel" -> beforeEdges.add(link.sourceId to link.targetId)
            "prequel" -> beforeEdges.add(link.targetId to link.sourceId)
        }
    }

    for (link in validLinks) {
        val rel = link.relation?.trim()?.lowercase().orEmpty()
        if ((rel == "sequel" || rel == "prequel") &&
            link.sourceId !in isRecap &&
            link.targetId !in isRecap
        ) {
            seqAdj[link.sourceId]?.add(link.targetId)
            seqAdj[link.targetId]?.add(link.sourceId)
        }
    }

    // Компоненты связности основной сюжетной линии по sequel/prequel (без рекапов).
    val visited = mutableSetOf<Long>()
    val components = mutableListOf<List<ShikiFranchiseNode>>()
    for (node in cleanNodes) {
        if (node.id in isRecap || node.id in visited) continue
        val comp = mutableListOf<ShikiFranchiseNode>()
        val queue = ArrayDeque<Long>()
        queue.add(node.id)
        visited.add(node.id)
        while (queue.isNotEmpty()) {
            val cur = queue.removeFirst()
            nodeById[cur]?.let(comp::add)
            for (nxt in seqAdj[cur].orEmpty()) {
                if (visited.add(nxt)) queue.add(nxt)
            }
        }
        components.add(comp)
    }

    fun isChildComponent(comp: List<ShikiFranchiseNode>): Boolean {
        var childCount = 0
        for (n in comp) {
            if (n.id in hasParentStory || n.id in isSpinOff || n.id in isSideStory) childCount++
        }
        return childCount > 0 && childCount * 2 >= comp.size
    }

    fun scoreComponent(comp: List<ShikiFranchiseNode>): Int {
        var score = 0
        for (n in comp) {
            val kind = n.kind.orEmpty()
            score += when {
                TV_SERIAL_RE.containsMatchIn(kind) -> 20
                MOVIE_OR_ONA_RE.containsMatchIn(kind) -> 6
                TV_SPECIAL_RE.containsMatchIn(kind) -> 4
                else -> 1
            }
            if (n.id in isParentTarget) score += 10
        }
        if (isChildComponent(comp)) score -= 100
        score += comp.size * 3
        return score
    }

    fun earliestDatedTimestamp(comp: List<ShikiFranchiseNode>): Long =
        comp.filter { it.year != null && it.year > 0 }
            .minOfOrNull { it.date ?: (it.year!!.toLong() * SECONDS_PER_YEAR) }
            ?: Long.MAX_VALUE

    val sortedComponents = components.sortedWith(
        compareByDescending<List<ShikiFranchiseNode>> { scoreComponent(it) }
            .thenBy { earliestDatedTimestamp(it) }
            .thenBy { it.minOfOrNull { n -> n.id } ?: Long.MAX_VALUE },
    )

    val currentComp = sortedComponents.firstOrNull { comp -> comp.any { it.id == currentId } }
    val bestComp = sortedComponents.firstOrNull { it.size >= 2 && !isChildComponent(it) }

    val mainRaw: List<ShikiFranchiseNode>
    val defaultMode: WatchOrderMode
    when {
        currentComp != null && currentComp.size >= 2 -> {
            mainRaw = currentComp
            defaultMode = WatchOrderMode.MAIN
        }
        bestComp != null -> {
            mainRaw = bestComp
            defaultMode = WatchOrderMode.ALL
        }
        else -> {
            mainRaw = cleanNodes
            defaultMode = WatchOrderMode.MAIN
        }
    }

    val mainIds = mainRaw.map { it.id }.toSet()

    fun sortNodes(nodes: List<ShikiFranchiseNode>): List<ShikiFranchiseNode> {
        val dated = nodes.filter { it.year != null && it.year > 0 }
        val undated = nodes.filter { it.year == null || it.year <= 0 }

        val datedTopo = computeTopoRanks(dated.map { it.id }.toSet(), beforeEdges)
        val sortedDated = dated.sortedWith(
            compareBy<ShikiFranchiseNode> { it.date ?: (it.year!!.toLong() * SECONDS_PER_YEAR) }
                .thenByDescending { it.id in mainIds }
                .thenBy { datedTopo[it.id] ?: Int.MAX_VALUE }
                .thenBy { it.id },
        )

        val undatedTopo = computeTopoRanks(undated.map { it.id }.toSet(), beforeEdges)
        val sortedUndated = undated.sortedWith(
            compareBy<ShikiFranchiseNode> { undatedTopo[it.id] ?: Int.MAX_VALUE }
                .thenBy { it.id },
        )

        return sortedDated + sortedUndated
    }

    fun toItem(node: ShikiFranchiseNode): WatchOrderItem {
        val inMain = node.id in mainIds
        val roleLabel = when {
            node.id in isRecap -> "Пересказ"
            inMain -> shortKindLabel(node.kind)
            node.id in isSpinOff -> "Спин-офф"
            node.id in isSideStory -> "Дополнение"
            node.id in isAltVersion -> "Другая версия"
            else -> shortKindLabel(node.kind)
        }
        val yearLabel = node.year?.takeIf { it > 0 }?.toString() ?: "Анонс"
        return WatchOrderItem(
            id = node.id,
            title = node.name.ifBlank { "#${node.id}" },
            posterUrl = posterResolver(node.id, node.imageUrl),
            yearLabel = yearLabel,
            roleLabel = roleLabel,
            subtitle = formatSubtitle(yearLabel, roleLabel),
            isMain = inMain && node.id !in isRecap,
        )
    }

    return WatchOrder(
        main = sortNodes(mainRaw).map(::toItem),
        all = sortNodes(cleanNodes).map(::toItem),
        defaultMode = defaultMode,
    )
}

/** Фолбэк из `/api/animes/{id}/related`, если у тайтла нет полноценного графа `/franchise`. */
fun buildWatchOrderFromRelated(
    current: ShikiAnimeDetails,
    related: List<ShikiRelatedNode>,
    preferFull: Boolean = false,
    isAllowed: (Long) -> Boolean = ContentPolicy::allowed,
): WatchOrder {
    data class Entry(
        val id: Long,
        val title: String,
        val posterUrl: String,
        val airedOn: String,
        val roleLabel: String,
    )

    val byId = linkedMapOf<Long, Entry>()
    for (node in related) {
        val anime = node.anime ?: continue
        if (anime.id <= 0L || !isAllowed(anime.id) || anime.id in byId) continue
        byId[anime.id] = Entry(
            id = anime.id,
            title = anime.russian?.ifBlank { null } ?: anime.name,
            posterUrl = posterFor(anime.id, anime.image, preferFull),
            airedOn = anime.airedOn?.trim().orEmpty(),
            roleLabel = normalizeRelationLabel(node.relation, node.relationRussian),
        )
    }
    if (isAllowed(current.id)) {
        byId[current.id] = Entry(
            id = current.id,
            title = current.russian?.ifBlank { null } ?: current.name,
            posterUrl = posterFor(current.id, current.image, preferFull),
            airedOn = current.airedOn?.trim().orEmpty(),
            roleLabel = shortKindLabel(current.kind),
        )
    }

    if (byId.size < 2) return WatchOrder()

    val sorted = byId.values.sortedWith(
        compareBy<Entry> { if (it.airedOn.length >= 4) 0 else 1 }
            .thenBy { it.airedOn }
            .thenBy { it.id },
    )
    val items = sorted.map { e ->
        val yearLabel = e.airedOn.take(4).takeIf { it.length == 4 && it.all(Char::isDigit) } ?: "Анонс"
        WatchOrderItem(
            id = e.id,
            title = e.title,
            posterUrl = e.posterUrl,
            yearLabel = yearLabel,
            roleLabel = e.roleLabel,
            subtitle = formatSubtitle(yearLabel, e.roleLabel),
            isMain = true,
        )
    }
    return WatchOrder(main = items, all = items, defaultMode = WatchOrderMode.MAIN)
}
