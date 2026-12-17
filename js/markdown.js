/**
 * UTF-8 Markdown serializer for trade meeting minutes.
 * Intentionally excludes raw audio and full transcript text per PRD.
 */
(function (global) {
  'use strict';

  function sanitizeFilenamePart(value) {
    return String(value || '')
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, ' ');
  }

  function buildFilename({ partner, meetingDate }) {
    const parts = ['회의록'];
    const p = sanitizeFilenamePart(partner);
    const d = sanitizeFilenamePart(meetingDate);
    if (p) parts.push(p);
    if (d) parts.push(d);
    return parts.join('_') + '.md';
  }

  function escapeCell(value) {
    return String(value || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
  }

  function formatBullets(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => (line.startsWith('- ') || line.startsWith('* ') ? line : `- ${line}`));
  }

  function buildMarkdown({ title, partner, meetingDate, rows, agreedText, openText }) {
    const cleanTitle = String(title || '').trim();
    const cleanPartner = String(partner || '').trim();
    const cleanDate = String(meetingDate || '').trim();

    const lines = [];
    lines.push(`# ${cleanTitle || '무역 회의록'}`);
    lines.push('');

    const metaLines = [];
    if (cleanPartner) metaLines.push(`- **거래처**: ${cleanPartner}`);
    if (cleanDate) metaLines.push(`- **회의일**: ${cleanDate}`);
    if (metaLines.length > 0) {
      lines.push(...metaLines);
      lines.push('');
    }

    lines.push('## 거래 조건');
    lines.push('');
    if (Array.isArray(rows) && rows.length > 0) {
      lines.push('| 품목 | 단가·통화 | 수량·단위 | 납기 | 합의 상태 |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const row of rows) {
        lines.push(
          `| ${escapeCell(row.itemName || '미언급')} | ${escapeCell(row.unitPrice || '미언급')} | ${escapeCell(row.quantity || '미언급')} | ${escapeCell(row.delivery || '미언급')} | ${escapeCell(row.status || '미언급')} |`
        );
      }
    } else {
      lines.push('등록된 거래 조건이 없습니다.');
    }
    lines.push('');

    const agreedBullets = formatBullets(agreedText);
    if (agreedBullets.length > 0) {
      lines.push('## 합의 사항');
      lines.push('');
      lines.push(...agreedBullets);
      lines.push('');
    }

    const openBullets = formatBullets(openText);
    if (openBullets.length > 0) {
      lines.push('## 추가 확인 사항');
      lines.push('');
      lines.push(...openBullets);
      lines.push('');
    }

    return lines.join('\n');
  }

  function downloadMarkdown(minutesData) {
    const md = buildMarkdown(minutesData);
    const filename = buildFilename(minutesData);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { filename, content: md };
  }

  global.TradeMarkdown = {
    buildFilename,
    buildMarkdown,
    downloadMarkdown,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.TradeMarkdown;
  }
})(typeof window !== 'undefined' ? window : globalThis);
