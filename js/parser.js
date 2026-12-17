/**
 * Rule-based Korean trade meeting parser.
 * Extracts item conditions (price, quantity, delivery), agreement status,
 * agreed summary bullets, and follow-up items strictly from transcript text
 * without inventing missing currencies, units, or dates.
 */
(function (global) {
  'use strict';

  const CURRENCY_PATTERN =
    '(?:달러|불|USD|원|KRW|유로|EUR|엔|JPY|위안|CNY|RMB|파운드|GBP|페소|바트)';
  const UNIT_PRICE_PREFIX =
    '(?:개당|장당|벌당|세트당|박스당|상자당|팩당|켤레당|족당|미터당|킬로당|kg당|톤당|단위당|병당|캔당|롤당)';
  const QTY_UNIT_PATTERN =
    '(?:장|개|벌|세트|박스|상자|카톤|CTN|팩|켤레|족|자루|통|병|캔|롤|미터|m|야드|yd|킬로그램|킬로|kg|g|톤|ton|pcs|ea|포대|대|권|매)';

  const DEFERRED_OR_UNCERTAIN_RE =
    /(?:미정|추후|다음\s*회의|나중에|다시\s*(?:정하|확인|논의|협의|말씀)|보류|확인\s*(?:필요|해|후|이\s*필요)|알아보|문의|여쭤|검토|제안|고려|조율|협의\s*중|협상|논의\s*중|초안|가견적|견적|어떨까|가능할까|할\s*예정|생각\s*중)/;

  const AGREED_RE =
    /(?:합의|확정|결정|계약|동의|수락|마무리|진행하겠|진행하죠|진행합시다|맞추겠|로\s*하죠|로\s*하겠습니다|로\s*정했|으로\s*하겠|으로\s*하죠|완료)/;

  const FILLER_PREFIX_RE =
    /^(?:네|예|음|어|아|그|자|우선|먼저|그리고|또한|참고로|추가로|그러면|그럼|다음은|다음으로|이번에는|이번에|일단|저희|우리|지금|오늘|해당|관련해서|말씀드리면|정리하면|요약하면)[\s,]+/;

  const NON_ITEM_TOKENS_RE =
    /^(?:단가|가격|금액|수량|물량|납기|남기|납품|선적|출고|도착|배송|일정|조건|합의|확인|내용|부분|경우|건|것|거|그것|그건|이것|이건|저것|저건|둘\s*다|모두|전체)$/;

  function normalizeText(str) {
    return String(str || '').replace(/\s+/g, ' ').trim();
  }

  function extractPrices(text) {
    const matches = [];
    // e.g. "장당 3달러", "개당 8.5달러", "USD 12", "15,000원"
    const rePost = new RegExp(
      `(?:(${UNIT_PRICE_PREFIX})\\s*)?(\\d+(?:[.,]\\d+)*)\\s*(${CURRENCY_PATTERN})`,
      'gi'
    );
    const reSymbol = new RegExp(
      `(?:(${UNIT_PRICE_PREFIX})\\s*)?(\\$|€|¥|₩|USD|EUR|KRW|CNY|JPY|GBP)\\s*(\\d+(?:[.,]\\d+)*)`,
      'gi'
    );

    const usedRanges = [];
    let m;
    while ((m = rePost.exec(text)) !== null) {
      const prefix = m[1] ? m[1].trim() : '';
      const num = m[2].replace(/,/g, '');
      const cur = m[3];
      const display = (prefix ? prefix + ' ' : '') + m[2] + cur;
      const normalizedKey = num + '|' + cur.toUpperCase();
      usedRanges.push([m.index, m.index + m[0].length]);
      matches.push({ display, normalizedKey, index: m.index, end: m.index + m[0].length });
    }
    while ((m = reSymbol.exec(text)) !== null) {
      const overlaps = usedRanges.some(([s, e]) => m.index < e && m.index + m[0].length > s);
      if (overlaps) continue;
      const prefix = m[1] ? m[1].trim() : '';
      const cur = m[2];
      const num = m[3].replace(/,/g, '');
      const display = (prefix ? prefix + ' ' : '') + cur + ' ' + m[3];
      const normalizedKey = num + '|' + cur.toUpperCase();
      matches.push({ display, normalizedKey, index: m.index, end: m.index + m[0].length });
    }
    return matches.sort((a, b) => a.index - b.index);
  }

  function extractQuantities(text) {
    const matches = [];
    const re = new RegExp(
      `(\\d+(?:[.,]\\d+)*)\\s*(${QTY_UNIT_PATTERN})(?![가-힣a-zA-Z0-9]|당)`,
      'gi'
    );
    let m;
    while ((m = re.exec(text)) !== null) {
      // Avoid matching date parts like "1월 20일" or prices already ending in currency
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 2);
      if (/^당/.test(after)) continue;
      const num = m[1].replace(/,/g, '');
      const unit = m[2];
      const display = m[1] + unit;
      const normalizedKey = num + '|' + unit.toLowerCase();
      matches.push({ display, normalizedKey, index: m.index, end: m.index + m[0].length });
    }
    return matches;
  }

  function extractDeliveries(text) {
    const matches = [];
    const datePatterns = [
      /\d{4}년\s*\d{1,2}월\s*\d{1,2}일(?:\s*(?:까지|선적|납품|출고|도착|예정))?/g,
      /\d{1,2}월\s*\d{1,2}일(?:\s*(?:까지|선적|납품|출고|도착|예정))?/g,
      /\d{1,2}월\s*(?:초|중순|말)(?:까지)?(?:\s*(?:선적|납품|출고|도착))?/g,
      /\d{1,2}\/\d{1,2}(?:\s*(?:까지|선적|납품|출고|도착))?/g,
      /(?:이번\s*달|다음\s*달|이달|익월|금월|내달|차주|다음\s*주)\s*(?:초|중순|말)?(?:\s*(?:까지|선적|납품|출고))?/g,
      /\d+\s*(?:일|주|개월)\s*(?:이내|내|후|정도\s*소요|소요)/g,
    ];

    const used = [];
    for (const re of datePatterns) {
      let m;
      while ((m = re.exec(text)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (used.some(([s, e]) => start < e && end > s)) continue;
        used.push([start, end]);
        const val = normalizeText(m[0]);
        matches.push({
          display: val,
          normalizedKey: val.replace(/\s+/g, ''),
          index: start,
          end,
          uncertain: false,
        });
      }
    }

    const mentionsDeliveryKeyword =
      /(?:납기|납품\s*기한|선적|출고|납품|도착|배송)/.test(text) ||
      /남기(?:는|가|를)\s*.*?(?:미정|추후|다음\s*회의|정하|보류|확인)/.test(text);
    const hasUncertainCue = DEFERRED_OR_UNCERTAIN_RE.test(text);

    return {
      dates: matches.sort((a, b) => a.index - b.index),
      mentionsDeliveryKeyword,
      hasUncertainCue,
    };
  }

  function cleanCandidateItem(raw) {
    let s = normalizeText(raw);
    for (let i = 0; i < 4; i++) {
      s = s.replace(FILLER_PREFIX_RE, '').trim();
    }
    // Strip trailing Korean topic/subject/object particles
    s = s.replace(/[은는이가의를을도만]+$/, '').trim();
    // Remove leading/trailing punctuation
    s = s.replace(/^[,.\-:/·]+|[,.\-:/·]+$/g, '').trim();
    // Reject if empty or purely generic keyword
    if (!s || NON_ITEM_TOKENS_RE.test(s)) return null;
    // Reject if it starts with a number only without letters
    if (/^\d+$/.test(s)) return null;
    // Trim overly long clause prefixes if comma exists
    if (s.includes(',')) {
      const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
      if (parts.length > 0) {
        s = parts[parts.length - 1].replace(/[은는이가의를을도만]+$/, '').trim();
      }
    }
    if (!s || NON_ITEM_TOKENS_RE.test(s) || s.length > 32) return null;
    return s;
  }

  function extractItemName(text, firstConditionIndex) {
    // 1. Explicit "품목은 X"
    const explicit = text.match(/품목(?:은|는|이)?\s*([가-힣a-zA-Z0-9\s\-_]{1,25}?)(?:이고|이며|,|\s+\d|\s+(?:단가|수량|납기))/);
    if (explicit) {
      const cleaned = cleanCandidateItem(explicit[1]);
      if (cleaned) return cleaned;
    }

    // 2. Topic phrase before first numeric condition
    if (firstConditionIndex !== null && firstConditionIndex > 0) {
      const prefix = text.slice(0, firstConditionIndex).trim();
      // Topic marker followed by trailing modifier (e.g. "가방은 계당", "면 티셔츠는 이번에")
      const splitTopic = prefix.match(/^(.+?)[은는]\s+(.*)$/);
      if (splitTopic) {
        const cleanedTopic = cleanCandidateItem(splitTopic[1]);
        if (cleanedTopic) return cleanedTopic;
      }
      const topicMatch = prefix.match(/([가-힣a-zA-Z0-9][가-힣a-zA-Z0-9\s\-]{0,24}?)[은는]\s*(?:단가|가격|수량|납기)?$/);
      if (topicMatch) {
        const cleaned = cleanCandidateItem(topicMatch[1]);
        if (cleaned) return cleaned;
      }
      const cleaned = cleanCandidateItem(prefix);
      if (cleaned) return cleaned;
    }

    // 3. Topic phrase at sentence start even when condition is keyword-based
    const startTopic = text.match(/^([가-힣a-zA-Z0-9][가-힣a-zA-Z0-9\s\-]{0,24}?)[은는]\s+/);
    if (startTopic) {
      const cleaned = cleanCandidateItem(startTopic[1]);
      if (cleaned) return cleaned;
    }

    return null;
  }

  function hasExplicitAmbiguousReference(text) {
    return /(?:그건|그것은|이건|이것은|저건|저것은|둘\s*다|모두|나머지)/.test(text);
  }

  function splitIntoClauses(segments) {
    const clauses = [];
    for (const seg of segments) {
      const text = normalizeText(seg.text);
      if (!text) continue;
      // Split by sentence-ending punctuation first, then contrastive connectors
      const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
      for (const sent of sentences) {
        const subParts = sent
          .split(/(?<=(?:합의했는데|확정했는데|결정했는데|정했는데|했는데|지만))\s+/)
          .filter(Boolean);
        for (const part of subParts) {
          clauses.push({
            text: part,
            start: seg.start,
            end: seg.end,
          });
        }
      }
    }
    return clauses;
  }

  function computeConditionState(values, hasUncertain, hasAgreed) {
    if (values.length === 0) return 'unmentioned';
    const distinct = new Set(values.map((v) => v.normalizedKey));
    if (distinct.size > 1) return 'check';
    if (hasUncertain) return 'check';
    if (hasAgreed) return 'agreed';
    // Mentioned without explicit agreement cue -> never mark as agreed
    return 'check';
  }

  function formatStatusSummary(item) {
    const agreed = [];
    const check = [];

    if (item.priceState === 'agreed') agreed.push('단가');
    else if (item.priceState === 'check') check.push('단가');

    if (item.qtyState === 'agreed') agreed.push('수량');
    else if (item.qtyState === 'check') check.push('수량');

    if (item.deliveryState === 'agreed') agreed.push('납기');
    else if (item.deliveryState === 'check') check.push('납기');

    const parts = [];
    if (agreed.length > 0) parts.push(`${agreed.join('·')} 합의`);
    if (check.length > 0) parts.push(`${check.join('·')} 확인 필요`);
    if (parts.length === 0) return '미언급';
    return parts.join(' / ');
  }

  function buildItemView(rawItem) {
    // Price resolution
    let unitPrice = '미언급';
    let priceState = 'unmentioned';
    if (rawItem.prices.length > 0) {
      const distinctPrices = new Set(rawItem.prices.map((p) => p.normalizedKey));
      if (distinctPrices.size > 1) {
        unitPrice = '확인 필요';
        priceState = 'check';
      } else {
        unitPrice = rawItem.prices[0].display;
        priceState = rawItem.priceAgreed && !rawItem.priceUncertain ? 'agreed' : 'check';
      }
    }

    // Quantity resolution
    let quantity = '미언급';
    let qtyState = 'unmentioned';
    if (rawItem.quantities.length > 0) {
      const distinctQty = new Set(rawItem.quantities.map((q) => q.normalizedKey));
      if (distinctQty.size > 1) {
        quantity = '확인 필요';
        qtyState = 'check';
      } else {
        quantity = rawItem.quantities[0].display;
        qtyState = rawItem.qtyAgreed && !rawItem.qtyUncertain ? 'agreed' : 'check';
      }
    }

    // Delivery resolution
    let delivery = '미언급';
    let deliveryState = 'unmentioned';
    if (rawItem.deliveryDates.length > 0) {
      const distinctDates = new Set(rawItem.deliveryDates.map((d) => d.normalizedKey));
      if (distinctDates.size > 1 || rawItem.deliveryUncertain) {
        delivery = '확인 필요';
        deliveryState = 'check';
      } else {
        delivery = rawItem.deliveryDates[0].display;
        deliveryState = rawItem.deliveryAgreed && !rawItem.deliveryUncertain ? 'agreed' : 'check';
      }
    } else if (rawItem.deliveryMentioned) {
      delivery = '확인 필요';
      deliveryState = 'check';
    }

    const view = {
      id: rawItem.id,
      itemName: rawItem.itemName || '확인 필요',
      unitPrice,
      quantity,
      delivery,
      priceState,
      qtyState,
      deliveryState,
      status: '',
      evidence: rawItem.evidence,
      startTime: rawItem.evidence.length > 0 ? rawItem.evidence[0].start : 0,
      endTime: rawItem.evidence.length > 0 ? rawItem.evidence[rawItem.evidence.length - 1].end : 0,
      notes: rawItem.notes,
    };
    view.status = formatStatusSummary(view);
    return view;
  }

  /**
   * Parse normalized transcript segments into structured trade items,
   * agreed items list, and open/follow-up items list.
   */
  function parseTranscript(segments) {
    const clauses = splitIntoClauses(segments || []);
    const items = [];
    const generalAgreements = [];
    const generalChecks = [];
    let currentItem = null;
    let itemSeq = 1;

    function createEmptyItem(name) {
      return {
        id: 'item-' + itemSeq++,
        itemName: name,
        prices: [],
        quantities: [],
        deliveryDates: [],
        priceAgreed: false,
        priceUncertain: false,
        qtyAgreed: false,
        qtyUncertain: false,
        deliveryAgreed: false,
        deliveryMentioned: false,
        deliveryUncertain: false,
        evidence: [],
        notes: [],
      };
    }

    for (const clause of clauses) {
      const text = clause.text;
      const prices = extractPrices(text);
      const quantities = extractQuantities(text);
      const deliveryInfo = extractDeliveries(text);

      const hasAnyCondition =
        prices.length > 0 ||
        quantities.length > 0 ||
        deliveryInfo.dates.length > 0 ||
        deliveryInfo.mentionsDeliveryKeyword;

      const indices = [
        ...prices.map((p) => p.index),
        ...quantities.map((q) => q.index),
        ...deliveryInfo.dates.map((d) => d.index),
      ];
      const firstCondIdx = indices.length > 0 ? Math.min(...indices) : null;

      const isUncertain = DEFERRED_OR_UNCERTAIN_RE.test(text);
      const isAgreed = AGREED_RE.test(text) && !isUncertain;

      if (!hasAnyCondition) {
        if (isUncertain) {
          generalChecks.push({ text, start: clause.start, end: clause.end });
        } else if (isAgreed) {
          generalAgreements.push({ text, start: clause.start, end: clause.end });
        }
        continue;
      }

      const detectedItemName = extractItemName(text, firstCondIdx);
      const ambiguousRef = hasExplicitAmbiguousReference(text);

      let targetItem = null;
      if (detectedItemName) {
        // Check if it matches an already created item
        const existing = items.find((it) => it.itemName === detectedItemName);
        if (existing) {
          targetItem = existing;
        } else {
          targetItem = createEmptyItem(detectedItemName);
          items.push(targetItem);
        }
        currentItem = targetItem;
      } else if (ambiguousRef || !currentItem) {
        // Ambiguous link or no prior item -> mark item name as 확인 필요
        targetItem = createEmptyItem('확인 필요');
        items.push(targetItem);
        if (ambiguousRef) {
          targetItem.notes.push('품목 연결 모호');
        }
        currentItem = targetItem;
      } else {
        // Follow-up sentence about the active item (e.g., "납기는 다음 회의에서 정하겠습니다.")
        targetItem = currentItem;
      }

      // Attach conditions and evidence
      targetItem.evidence.push({ text, start: clause.start, end: clause.end });

      if (prices.length > 0) {
        targetItem.prices.push(...prices);
        if (isAgreed) targetItem.priceAgreed = true;
        if (isUncertain || new Set(prices.map((p) => p.normalizedKey)).size > 1) {
          targetItem.priceUncertain = true;
        }
      }

      if (quantities.length > 0) {
        targetItem.quantities.push(...quantities);
        if (isAgreed) targetItem.qtyAgreed = true;
        if (isUncertain || new Set(quantities.map((q) => q.normalizedKey)).size > 1) {
          targetItem.qtyUncertain = true;
        }
      }

      if (deliveryInfo.dates.length > 0) {
        targetItem.deliveryDates.push(...deliveryInfo.dates);
        targetItem.deliveryMentioned = true;
        if (isAgreed) targetItem.deliveryAgreed = true;
        if (isUncertain || new Set(deliveryInfo.dates.map((d) => d.normalizedKey)).size > 1) {
          targetItem.deliveryUncertain = true;
        }
      } else if (deliveryInfo.mentionsDeliveryKeyword) {
        targetItem.deliveryMentioned = true;
        if (isUncertain || !isAgreed) {
          targetItem.deliveryUncertain = true;
        }
      }
    }

    const rows = items.map(buildItemView);

    // Build human-editable agreed & follow-up bullets
    const agreedItems = [];
    const openItems = [];

    for (const row of rows) {
      const agreedParts = [];
      if (row.priceState === 'agreed') agreedParts.push(`단가 ${row.unitPrice}`);
      if (row.qtyState === 'agreed') agreedParts.push(`수량 ${row.quantity}`);
      if (row.deliveryState === 'agreed') agreedParts.push(`납기 ${row.delivery}`);
      if (agreedParts.length > 0) {
        agreedItems.push(`${row.itemName}: ${agreedParts.join(', ')} 합의`);
      }

      const checkParts = [];
      if (row.itemName === '확인 필요') checkParts.push('품목 확인 필요');
      if (row.priceState === 'check') {
        checkParts.push(row.unitPrice === '확인 필요' ? '단가 확인 필요(복수 가격 또는 모호)' : `단가 확인 필요(${row.unitPrice} 제안·검토)`);
      }
      if (row.qtyState === 'check') {
        checkParts.push(row.quantity === '확인 필요' ? '수량 확인 필요' : `수량 확인 필요(${row.quantity})`);
      }
      if (row.deliveryState === 'check') {
        checkParts.push(row.delivery === '확인 필요' ? '납기 확인 필요' : `납기 확인 필요(${row.delivery})`);
      }
      if (row.unitPrice === '미언급') checkParts.push('단가 미언급');
      if (row.quantity === '미언급') checkParts.push('수량 미언급');
      if (row.delivery === '미언급') checkParts.push('납기 미언급');

      if (checkParts.length > 0) {
        openItems.push(`${row.itemName}: ${checkParts.join(', ')}`);
      }
    }

    for (const ga of generalAgreements) {
      agreedItems.push(ga.text);
    }
    for (const gc of generalChecks) {
      openItems.push(gc.text);
    }

    return {
      rows,
      agreedText: agreedItems.join('\n'),
      openText: openItems.join('\n'),
    };
  }

  global.TradeParser = {
    parseTranscript,
    extractPrices,
    extractQuantities,
    extractDeliveries,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.TradeParser;
  }
})(typeof window !== 'undefined' ? window : globalThis);
