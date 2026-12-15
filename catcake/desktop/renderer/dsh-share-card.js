(() => {
  'use strict';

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
