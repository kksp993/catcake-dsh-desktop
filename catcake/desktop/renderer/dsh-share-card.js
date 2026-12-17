(() => {
  'use strict';

  const MAX_SHARE_LINKS = 24;

  function quoteRoleLabel(role) {
    if (role === 'user') return '你的消息';
    if (role === 'error') return '异常提示';
    return '猫猫糕回复';
  }

  function applyCakeAvatar(imgEl, appearance) {
    const paths = window.catTheme?.resolveCakeImagePaths?.(appearance?.cake, appearance?.renderMode) || {
      primary: 'cakes3d/cake01.webp',
      fallback: 'cakes/cake01.webp',
      finalFallback: 'cakes/cake01.webp',
    };
    const candidates = Array.from(new Set([paths.primary, paths.fallback, paths.finalFallback].filter(Boolean)));
    let step = 0;
    imgEl.alt = 'CatCake';
    imgEl.src = candidates[0] || 'cakes/cake01.webp';
    imgEl.addEventListener('error', () => {
      step += 1;
      if (step < candidates.length) {
        imgEl.src = candidates[step];
      }
    });
  }

  function waitForImage(imgEl, timeoutMs = 4000) {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      const finish = () => {
        clearTimeout(timer);
        if (typeof imgEl.decode === 'function') {
          imgEl.decode().then(done, done);
        } else {
          done();
        }
      };
      if (imgEl.complete) {
        finish();
      } else {
        imgEl.addEventListener('load', finish, { once: true });
        imgEl.addEventListener('error', finish, { once: true });
      }
    });
  }

  function nextAnimationFrame() {
    return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
  }

  function buildHeader(payload) {
    const header = document.createElement('header');
    header.className = 'share-header';

    const brand = document.createElement('div');
    brand.className = 'share-brand';

    const avatarWrap = document.createElement('div');
    avatarWrap.className = 'share-avatar-wrap';
    const avatar = document.createElement('img');
    avatar.className = 'share-avatar';
    applyCakeAvatar(avatar, payload.appearance);
    avatarWrap.append(avatar);

    const brandText = document.createElement('div');
    brandText.className = 'share-brand-text';
    const title = document.createElement('div');
    title.className = 'share-brand-title';
    title.textContent = 'CatCake · DSH';
    const sub = document.createElement('div');
    sub.className = 'share-brand-sub';
    sub.textContent = '你的本地智能陪伴与深度研究助手';
    brandText.append(title, sub);

    brand.append(avatarWrap, brandText);

    const meta = document.createElement('div');
    meta.className = 'share-header-meta';
    if (payload.meta?.modelName) {
      const modelPill = document.createElement('span');
      modelPill.className = 'share-meta-pill';
      modelPill.textContent = payload.meta.modelName;
      meta.append(modelPill);
    }
    if (payload.meta?.generatedAt) {
      const timePill = document.createElement('span');
      timePill.className = 'share-meta-pill muted';
      timePill.textContent = payload.meta.generatedAt;
      meta.append(timePill);
    }

    header.append(brand, meta);
    return header;
  }

  function buildQuestionSection(question) {
    const section = document.createElement('section');
    section.className = 'share-question';

    const head = document.createElement('div');
    head.className = 'share-section-head';
    const badge = document.createElement('span');
    badge.className = 'share-role-badge q';
    badge.textContent = 'Q';
    const title = document.createElement('span');
    title.className = 'share-section-title';
    title.textContent = '提问';
    head.append(badge, title);
    if (question.timeText) {
      const time = document.createElement('span');
      time.className = 'share-section-time';
      time.textContent = question.timeText;
      head.append(time);
    }
    section.append(head);

    if (Array.isArray(question.quotes) && question.quotes.length > 0) {
      const quotesWrap = document.createElement('div');
      quotesWrap.className = 'message-quotes';
      question.quotes.forEach((quote, idx) => {
        const card = document.createElement('div');
        card.className = 'message-quote-card';
        const src = document.createElement('div');
        src.className = 'message-quote-source';
        src.textContent = `❝ 引用 #${idx + 1} · 来自${quoteRoleLabel(quote.role)}`;
        const body = document.createElement('div');
        body.className = 'message-quote-text';
        body.textContent = quote.text || '';
        card.append(src, body);
        quotesWrap.append(card);
      });
      section.append(quotesWrap);
    }

    if (Array.isArray(question.references) && question.references.length > 0) {
      const refsWrap = document.createElement('div');
      refsWrap.className = 'message-refs';
      for (const ref of question.references) {
        const chip = document.createElement('div');
        chip.className = 'share-ref-static';
        const refTitle = document.createElement('div');
        refTitle.className = 'share-ref-title';
        refTitle.textContent = `📌 引用历史对话：${ref.title || '历史对话'} · ${ref.messageCount || 0} 条问答`;
        chip.append(refTitle);
        if (ref.preview) {
          const prev = document.createElement('p');
          prev.className = 'share-ref-preview';
          prev.textContent = ref.preview;
          chip.append(prev);
        }
        refsWrap.append(chip);
      }
      section.append(refsWrap);
    }

    if (Array.isArray(question.attachments) && question.attachments.length > 0) {
      const list = document.createElement('div');
      list.className = 'message-attachments';
      for (const att of question.attachments) {
        const item = document.createElement('div');
        item.className = 'message-attachment';
        if (att.previewDataUrl) {
          const thumb = document.createElement('img');
          thumb.src = att.previewDataUrl;
          thumb.alt = att.name || '附件图片';
          item.append(thumb);
        }
        const info = document.createElement('div');
        info.className = 'message-attachment-info';
        const attName = document.createElement('span');
        attName.className = 'message-attachment-name';
        attName.textContent = att.name || '附件';
        info.append(attName);
        if (att.sizeText) {
          const attMeta = document.createElement('span');
          attMeta.className = 'message-attachment-meta';
          attMeta.textContent = att.sizeText;
          info.append(attMeta);
        }
        item.append(info);
        list.append(item);
      }
      section.append(list);
    }

    if (question.text) {
      const body = document.createElement('div');
      body.className = 'user-text';
      if (window.catMarkdown?.renderPlainWithLinks) {
        body.append(window.catMarkdown.renderPlainWithLinks(question.text, document, {}));
      } else {
        body.textContent = question.text;
      }
      section.append(body);
    }

    return section;
  }

  function buildReplySection(reply) {
    const section = document.createElement('section');
    section.className = 'share-reply';

    const head = document.createElement('div');
    head.className = 'share-section-head';
    const badge = document.createElement('span');
    badge.className = 'share-role-badge a';
    badge.textContent = 'A';
    const title = document.createElement('span');
    title.className = 'share-section-title';
    title.textContent = '猫猫糕 / DSH';
    head.append(badge, title);
    if (reply.timeText) {
      const time = document.createElement('span');
      time.className = 'share-section-time';
      time.textContent = reply.timeText;
      head.append(time);
    }
    section.append(head);

    if (reply.hasThinking) {
      const pill = document.createElement('div');
      pill.className = 'share-think-pill';
      const icon = document.createElement('span');
      icon.className = 'share-think-icon';
      icon.textContent = '💭';
      const label = document.createElement('span');
      label.className = 'share-think-label';
      label.textContent = '已深度思考';
      pill.append(icon, label);
      if (reply.thinkingMs > 0 && window.catMarkdown?.formatThinkingDuration) {
        const dur = document.createElement('span');
        dur.className = 'md-think-duration';
        dur.textContent = `用时 ${window.catMarkdown.formatThinkingDuration(reply.thinkingMs)}`;
        pill.append(dur);
      }
      section.append(pill);
    }

    const mdBody = document.createElement('div');
    mdBody.className = 'md-body';
    if (window.catMarkdown?.renderMarkdown) {
      mdBody.append(window.catMarkdown.renderMarkdown(reply.text || '', document, {
        thinkDurationMs: 0,
      }));
    } else {
      const pre = document.createElement('pre');
      pre.className = 'message-raw';
      pre.textContent = reply.text || '';
      mdBody.append(pre);
    }

    // Keep any inline <details class="md-think"> blocks collapsed so CoT never floods the screenshot.
    for (const details of mdBody.querySelectorAll('details.md-think')) {
      details.open = false;
    }

    section.append(mdBody);
    return section;
  }

  function extractSafeHttpUrl(link) {
    const raw = String(link?.dataset?.mdUrl || link?.getAttribute?.('href') || '').trim();
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.toString();
    } catch {
      return '';
    }
  }

  function extractShareLinkLabel(link, url) {
    const text = String(link?.textContent || '').replace(/\s+/g, ' ').trim();
    if (link?.classList?.contains('md-img-ref')) {
      const alt = text.replace(/^🖼\s*/, '').trim();
      return alt ? `图片 · ${alt}` : '外部图片';
    }
    if (!text) return '';
    if (link?.dataset?.mdAutolink === '1') return '';
    if (text === url || text === url.replace(/\/$/, '')) return '';
    return text;
  }

  function collectAndAnnotateLinks(card) {
    const links = card.querySelectorAll(
      '.share-question .user-text a.md-link, .share-reply .md-body a.md-link, .share-reply .md-body a.md-img-ref',
    );
    const byUrl = new Map();
    const entries = [];
    let overflowCount = 0;

    for (const link of links) {
      const thinkDetails = link.closest('details.md-think');
      if (thinkDetails && !thinkDetails.open) continue;

      const url = extractSafeHttpUrl(link);
      if (!url) continue;

      const label = extractShareLinkLabel(link, url);
      let entry = byUrl.get(url);
      if (!entry) {
        if (entries.length >= MAX_SHARE_LINKS) {
          overflowCount += 1;
          byUrl.set(url, { overflow: true });
          continue;
        }
        entry = {
          index: entries.length + 1,
          url,
          label,
        };
        byUrl.set(url, entry);
        entries.push(entry);
      } else if (entry.overflow) {
        continue;
      } else if (!entry.label && label) {
        entry.label = label;
      }

      link.classList.add('has-share-ref');
      const refBadge = document.createElement('sup');
      refBadge.className = 'share-link-ref';
      refBadge.textContent = String(entry.index);
      link.after(refBadge);
    }

    return { entries, overflowCount };
  }

  function createLinkIconSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');

    const p1 = document.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M6.8 9.2a3.2 3.2 0 0 0 4.5 0l2.1-2.1a3.2 3.2 0 0 0-4.5-4.5L7.7 3.8');
    const p2 = document.createElementNS(ns, 'path');
    p2.setAttribute('d', 'M9.2 6.8a3.2 3.2 0 0 0-4.5 0L2.6 8.9a3.2 3.2 0 0 0 4.5 4.5l1.2-1.2');
    svg.append(p1, p2);
    return svg;
  }

  function buildLinksSection(entries, overflowCount) {
    const section = document.createElement('section');
    section.className = 'share-links-section';
    section.setAttribute('aria-label', '文内链接索引');

    const head = document.createElement('div');
    head.className = 'share-links-head';

    const headLeft = document.createElement('div');
    headLeft.className = 'share-links-head-left';

    const icon = document.createElement('span');
    icon.className = 'share-links-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.append(createLinkIconSvg());

    const title = document.createElement('span');
    title.className = 'share-links-title';
    title.textContent = '文内链接';

    const count = document.createElement('span');
    count.className = 'share-links-count';
    count.textContent = `共 ${entries.length + overflowCount} 条`;

    headLeft.append(icon, title, count);

    const hint = document.createElement('span');
    hint.className = 'share-links-hint';
    hint.textContent = '长按图片或识图即可提取链接';

    head.append(headLeft, hint);
    section.append(head);

    const list = document.createElement('ol');
    list.className = 'share-links-list';

    for (const entry of entries) {
      const item = document.createElement('li');
      item.className = 'share-link-item';

      const num = document.createElement('span');
      num.className = 'share-link-num';
      num.textContent = String(entry.index);

      const body = document.createElement('div');
      body.className = 'share-link-body';

      if (entry.label) {
        const labelEl = document.createElement('div');
        labelEl.className = 'share-link-label';
        labelEl.textContent = entry.label;
        body.append(labelEl);
      }

      const urlEl = document.createElement('div');
      urlEl.className = 'share-link-url';
      urlEl.textContent = entry.url;
      body.append(urlEl);

      item.append(num, body);
      list.append(item);
    }

    section.append(list);

    if (overflowCount > 0) {
      const overflowNote = document.createElement('div');
      overflowNote.className = 'share-links-overflow';
      overflowNote.textContent = `另有 ${overflowCount} 条链接未全部列出，完整内容请点击「复制」获取`;
      section.append(overflowNote);
    }

    return section;
  }

  function buildFooter(payload) {
    const footer = document.createElement('footer');
    footer.className = 'share-footer';

    const left = document.createElement('span');
    left.className = 'share-footer-left';
    left.textContent = 'CatCake DSH · 问答长图';

    const right = document.createElement('span');
    right.className = 'share-footer-right';
    const parts = [];
    if (payload.meta?.modelName) parts.push(payload.meta.modelName);
    if (payload.meta?.generatedAt) parts.push(payload.meta.generatedAt);
    right.textContent = parts.join(' · ');

    footer.append(left, right);
    return footer;
  }

  function adjustWideTables(container) {
    const wraps = container.querySelectorAll('.md-table-wrap');
    for (const wrap of wraps) {
      const firstRow = wrap.querySelector('tr');
      const colCount = firstRow ? firstRow.children.length : 0;
      if (colCount >= 6 || wrap.scrollWidth > wrap.clientWidth + 1) {
        wrap.classList.add('md-table-compact');
      }
    }
  }

  window.renderShareCard = async function renderShareCard(payload) {
    const stage = document.getElementById('shareStage');
    if (!stage) throw new Error('Missing #shareStage mount element.');

    stage.classList.remove('is-truncated');
    stage.style.height = '';

    if (window.catTheme?.resolveTheme && window.catTheme?.applyTheme) {
      const theme = window.catTheme.resolveTheme(payload?.appearance || {});
      window.catTheme.applyTheme(theme, document);
    }

    const card = document.createElement('article');
    card.className = 'share-card';

    const topBar = document.createElement('div');
    topBar.className = 'share-top-bar';
    card.append(topBar);
    card.append(buildHeader(payload));

    if (payload?.question) {
      card.append(buildQuestionSection(payload.question));
      const divider = document.createElement('hr');
      divider.className = 'share-divider';
      card.append(divider);
    }

    card.append(buildReplySection(payload?.reply || {}));

    const { entries: shareLinks, overflowCount } = collectAndAnnotateLinks(card);
    if (shareLinks.length > 0) {
      card.classList.add('has-share-links');
      card.append(buildLinksSection(shareLinks, overflowCount));
    }

    card.append(buildFooter(payload));

    stage.replaceChildren(card);

    adjustWideTables(stage);

    try {
      if (document.fonts?.ready) {
        await document.fonts.ready;
      }
    } catch {
      /* ignore font wait errors */
    }

    const images = Array.from(stage.querySelectorAll('img'));
    await Promise.all(images.map((img) => waitForImage(img)));

    await nextAnimationFrame();
    await nextAnimationFrame();

    adjustWideTables(stage);
    await nextAnimationFrame();

    const rect = stage.getBoundingClientRect();
    return {
      width: Math.ceil(rect.width),
      height: Math.ceil(rect.height),
    };
  };

  window.markShareCardTruncated = async function markShareCardTruncated(maxHeight) {
    const stage = document.getElementById('shareStage');
    if (!stage) return;
    stage.classList.add('is-truncated');
    stage.style.height = `${Math.max(120, Math.trunc(Number(maxHeight) || 15500))}px`;

    let banner = stage.querySelector('.share-truncated-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'share-truncated-banner';
      banner.textContent = '内容超长，已截取前段 · 完整内容请点击「复制」';
      stage.append(banner);
    }
    await nextAnimationFrame();
  };
})();
