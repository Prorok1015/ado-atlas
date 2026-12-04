// Localized string helper (guarded: degrades to the English fallback if i18n not ready).
const MD_L = (k, fallback, p) => (typeof window !== 'undefined' && window.i18n) ? window.i18n.t(k, p) : fallback;

class MarkdownEditor {
  constructor(containerEl, options = {}) {
    this.container = typeof containerEl === 'string' ? document.getElementById(containerEl) : containerEl;
    this.container.classList.add('md-editor');
    this.options = Object.assign({
      label: '',
      placeholder: '',
      allowAttachments: false,
      allowMentions: false,
      onInput: () => {}
    }, options);

    this.isEditMode = true;
    this.render();
    this.initElements();
    this.bindEvents();

    // Re-localize the static toolbar/labels when the interface language switches,
    // preserving the current text, edit/preview mode and disabled state.
    if (typeof window !== 'undefined' && window.i18n) {
      window.i18n.onChange(() => this.relocalize());
    }
  }

  // Rebuilds the static chrome (toolbar titles, label, placeholder, dropzone)
  // for the active language without losing editor content or state.
  relocalize() {
    if (!this.container || !this.textarea) return;
    if (this.container.classList.contains('fullscreen')) return; // avoid disrupting an active fullscreen session
    const text = this.textarea.value;
    const wasEdit = this.isEditMode;
    const wasDisabled = this.textarea.disabled;
    this.render();
    this.initElements();
    this.bindEvents();
    this.textarea.value = text;
    if (!wasEdit) this.togglePreview(true);
    if (wasDisabled) this.setDisabled(true);
  }

  render() {
    this.container.innerHTML = `
      <div class="desc-tools">
        <label class="dlabel">${htmlEsc(this.options.label)}</label>
        <div class="dfmt">
          <button type="button" class="dbtn dbtn-i-only" data-fmt="bold"   title="${htmlEsc(MD_L('md.bold', 'Bold (Ctrl+B)'))}"><b>B</b></button>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="italic" title="${htmlEsc(MD_L('md.italic', 'Italic (Ctrl+I)'))}"><i>I</i></button>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="strike" title="${htmlEsc(MD_L('md.strike', 'Strikethrough'))}"><s>S</s></button>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="code"   title="${htmlEsc(MD_L('md.code', 'Inline code'))}">&lt;/&gt;</button>
          <span class="dsep"></span>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="h"      title="${htmlEsc(MD_L('md.heading', 'Heading (cycles #, ##, ###)'))}">H</button>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="ul"     title="${htmlEsc(MD_L('md.bulletedList', 'Bulleted list'))}">•</button>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="ol"     title="${htmlEsc(MD_L('md.numberedList', 'Numbered list'))}">1.</button>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="quote"  title="${htmlEsc(MD_L('md.quote', 'Quote'))}">”</button>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="link"   title="${htmlEsc(MD_L('md.insertLink', 'Insert link'))}"><ui-icon name="link"></ui-icon></button>
          <button type="button" class="dbtn dbtn-i-only" data-fmt="table"  title="${htmlEsc(MD_L('md.insertTable', 'Insert table'))}"><ui-icon name="table"></ui-icon></button>
          <span class="dsep"></span>
          <button type="button" class="dbtn icon ai-btn" id="ai-fmt-btn" title="AI Edit Text" style="color:var(--accent)"><ui-icon name="sparkles"></ui-icon></button>
        </div>
        <div class="dtspacer"></div>
        <button type="button" class="dbtn icon dbtn-toggle" title="${htmlEsc(MD_L('md.togglePreview', 'Toggle preview / edit'))}"><ui-icon name="eye"></ui-icon></button>
        <button type="button" class="dbtn icon dbtn-full" title="${htmlEsc(MD_L('md.toggleFullscreen', 'Toggle fullscreen mode (Esc to exit)'))}"><ui-icon name="maximize"></ui-icon></button>
      </div>
      <div class="desc-wrap">
        <textarea placeholder="${htmlEsc(this.options.placeholder)}"></textarea>
        <div class="mdview" style="display:none"></div>
        ${this.options.allowAttachments ? `<div class="desc-dropzone"><div class="ddz-inner"><ui-icon name="paperclip"></ui-icon> ${htmlEsc(MD_L('md.dropToAttach', 'Drop to attach & insert into description'))}</div></div>` : ''}
      </div>
      ${this.options.allowAttachments ? '<input type="file" multiple style="display:none">' : ''}
    `;
  }

  adjustHeight() {
    const ta = this.textarea;
    if (!ta) return;
    if (this.container.classList.contains('fullscreen')) {
      ta.style.height = '';
      return;
    }
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 'px';
  }

  initElements() {
    this.textarea = this.container.querySelector('textarea');
    this.previewDiv = this.container.querySelector('.mdview');
    this.toggleBtn = this.container.querySelector('.dbtn-toggle');
    this.fullBtn = this.container.querySelector('.dbtn-full');
    this.toolsDiv = this.container.querySelector('.dfmt');
    this.fileInput = this.container.querySelector('input[type="file"]');
    this.dropzone = this.container.querySelector('.desc-dropzone');
    this.wrap = this.container.querySelector('.desc-wrap');
    this.adjustHeight();
  }

  bindEvents() {
    this.toggleBtn.onclick = (e) => { e.preventDefault(); this.togglePreview(); };
    this.fullBtn.onclick = (e) => { e.preventDefault(); this.toggleFullscreen(); };
    this.toolsDiv.onclick = (e) => {
      const b = e.target.closest('.dbtn[data-fmt]');
      if (b) {
        e.preventDefault();
        this.handleFormat(b.dataset.fmt);
      }
    };
    
    const handleSelection = (e) => {
      const ta = this.textarea;
      const s = ta.selectionStart;
      const end = ta.selectionEnd;
      if (e && e.type === 'keyup') {
        // Modifier/Escape keyups (Ctrl+C, Shift…) don't change the selection: keep the bubble
        // where the mouse put it, and keep it hidden after Escape.
        if (e.key === 'Escape' || e.ctrlKey || e.metaKey) return;
        if (this._aiSel && this._aiSel.start === s && this._aiSel.end === end) return;
      }
      this._aiSel = { start: s, end };
      if (s !== end && ta.value.slice(s, end).trim()) {
        let x, y;
        if (e && e.type === 'mouseup') {
          x = e.clientX;
          y = e.clientY;
        } else {
          // Keyboard selection: the caret position isn't known, use the visible part of the textarea.
          const rect = ta.getBoundingClientRect();
          const top = Math.max(rect.top, 0);
          x = rect.left + rect.width / 2;
          y = Math.min(top + 40, rect.bottom, window.innerHeight - 8);
        }
        this.showSelectionIndicator(x, y, s, end);
        return;
      }
      this.hideSelectionIndicator();
    };

    this.textarea.addEventListener('mouseup', handleSelection);
    this.textarea.addEventListener('keyup', handleSelection);
    this.textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && MarkdownEditor._aiBubbleVisible(this)) {
        e.preventDefault();
        e.stopPropagation();
        this.hideSelectionIndicator();
      }
    });

    this.textarea.addEventListener('blur', () => {
      setTimeout(() => this.hideSelectionIndicator(), 150);
    });

    const aiBtn = this.container.querySelector('#ai-fmt-btn');
    if (aiBtn) {
      aiBtn.title = MD_L('md.aiEdit', 'Edit with AI') + ' (' + (window.i18n && window.i18n.kbd ? window.i18n.kbd(['mod', 'J']) : 'Ctrl+J') + ')';
      aiBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
      });
      aiBtn.onclick = (e) => {
        e.preventDefault();
        const ta = this.textarea;
        // No selection: edit the whole text.
        const s = ta.selectionStart !== ta.selectionEnd ? ta.selectionStart : 0;
        const end = ta.selectionStart !== ta.selectionEnd ? ta.selectionEnd : ta.value.length;
        this.hideSelectionIndicator();
        this.openAiMenu(s, end, aiBtn.getBoundingClientRect());
      };
    }

    this.textarea.oninput = () => {
      if (this.options.onInput) this.options.onInput();
      this.adjustHeight();
    };
    this.textarea.onchange = () => {
      if (this.options.onInput) this.options.onInput();
      this.adjustHeight();
    };

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.adjustHeight());
      this.resizeObserver.observe(this.textarea);
    } else {
      if (!this._windowResizeBound) {
        window.addEventListener('resize', () => this.adjustHeight());
        this._windowResizeBound = true;
      }
    }
    this.textarea.addEventListener('keydown', (e) => {
      if (this.options.allowMentions) {
        App.state.activeEditor = this;
        if (mentionState.open) {
          if (e.key === 'ArrowDown') { e.preventDefault(); moveMention(1); return; }
          if (e.key === 'ArrowUp') { e.preventDefault(); moveMention(-1); return; }
          if (e.key === 'Enter') { if (mentionState.rows.length) { e.preventDefault(); pickMention(); return; } }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMention(); return; }
        }
      }
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'b') { e.preventDefault(); this.handleFormat('bold'); }
        else if (k === 'i') { e.preventDefault(); this.handleFormat('italic'); }
        else if (k === 'k') { e.preventDefault(); this.handleFormat('link'); }
        else if (e.key === '`') { e.preventDefault(); this.handleFormat('code'); }
        // e.code so it works on non-Latin layouts; preventDefault also stops Chrome's Downloads shortcut.
        else if (e.code === 'KeyJ' && !e.shiftKey && !e.altKey && window.AITextEditor) { e.preventDefault(); this.openAiMenuAtCaret(); }
      }
    });

    if (this.options.allowAttachments) {
      this.fileInput.onchange = (e) => {
        const f = Array.from(e.target.files || []);
        e.target.value = '';
        if (f.length) this.uploadFiles(f, false);
      };
      this.textarea.addEventListener('paste', (e) => {
        if (App.state.cur == null) return;
        const items = (e.clipboardData && e.clipboardData.items) || [], files = [];
        for (const it of items) {
          if (it.kind === 'file') {
            const f = it.getAsFile();
            if (f) files.push(f);
          }
        }
        if (files.length) {
          e.preventDefault();
          this.uploadFiles(files, true);
        }
      });

      const hasFiles = e => ! ! (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
      let dragDepth = 0;
      this.wrap.addEventListener('dragenter', e => {
        if (!hasFiles(e) || App.state.cur == null) return;
        e.preventDefault(); dragDepth++; this.wrap.classList.add('dragover');
      });
      this.wrap.addEventListener('dragleave', e => {
        if (!hasFiles(e)) return;
        dragDepth--; if (dragDepth <= 0) { dragDepth = 0; this.wrap.classList.remove('dragover'); }
      });
      this.wrap.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
      this.wrap.addEventListener('drop', e => {
        dragDepth = 0; this.wrap.classList.remove('dragover');
        if (App.state.cur == null || !hasFiles(e)) return;
        e.preventDefault();
        const fs = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
        if (fs.length) this.uploadFiles(fs, true);
      });
    }

    if (this.options.allowMentions) {
      this.textarea.addEventListener('focus', () => { App.state.activeEditor = this; });
      this.textarea.addEventListener('input', () => { App.state.activeEditor = this; openOrUpdateMention(); });
      this.textarea.addEventListener('click', () => { App.state.activeEditor = this; openOrUpdateMention(); });
      this.textarea.addEventListener('keyup', e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
          App.state.activeEditor = this; openOrUpdateMention();
        }
      });
      this.textarea.addEventListener('blur', () => { scheduleCloseMention(); });
    }
  }

  get value() { return this.textarea.value; }
  set value(val) { this.set(val, false); }
  set(val, silent = false) {
    this.textarea.value = val || '';
    if (!silent && this.options.onInput) this.options.onInput();
    if (!this.isEditMode) {
      this.renderPreview();
    }
    this.adjustHeight();
  }

  togglePreview(forceOn) {
    const on = forceOn !== undefined ? forceOn : (this.textarea.style.display !== 'none');
    this.isEditMode = !on;
    if (on) {
      if (this.options.allowMentions && App.state.activeEditor === this) {
        closeMention();
      }
      this.renderPreview();
      this.textarea.style.display = 'none';
      this.previewDiv.style.display = 'block';
      this.toggleBtn.innerHTML = '<ui-icon name="edit"></ui-icon>';
      this.toggleBtn.title = MD_L('md.switchToEdit', 'switch to edit mode');
      this.toggleBtn.classList.add('on');
      this.container.classList.add('preview-mode');
    } else {
      this.previewDiv.style.display = 'none';
      this.textarea.style.display = 'block';
      this.toggleBtn.innerHTML = '<ui-icon name="eye"></ui-icon>';
      this.toggleBtn.title = MD_L('md.togglePreview', 'Toggle preview / edit');
      this.toggleBtn.classList.remove('on');
      this.container.classList.remove('preview-mode');
      this.textarea.focus();
    }
  }

  toggleFullscreen(forceOn) {
    const on = forceOn !== undefined ? forceOn : !this.container.classList.contains('fullscreen');
    
    let backdropId = 's_editor_backdrop_' + this.container.id;
    let backdrop = document.getElementById(backdropId);
    
    if (on) {
      if (!this._origParent) {
        this._origParent = this.container.parentNode;
        this._origNextSibling = this.container.nextSibling;
      }
      this.container.classList.add('fullscreen');
      this.fullBtn.classList.add('on');
      this.fullBtn.title = MD_L('md.exitFullscreen', 'Exit fullscreen mode');

      if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = backdropId;
        backdrop.className = 'modal-backdrop editor-backdrop';
        backdrop.onclick = () => this.toggleFullscreen(false);
        document.body.appendChild(backdrop);
      }
      
      // Move editor container to body to break out of any parent stacking context
      document.body.appendChild(this.container);

      if (window.LayerManager) {
        window.LayerManager.open(this.container, backdrop);
      }

      if (this.isEditMode) {
        this.textarea.focus();
      }
    } else {
      this.container.classList.remove('fullscreen');
      this.fullBtn.classList.remove('on');
      this.fullBtn.title = MD_L('md.toggleFullscreen', 'Toggle fullscreen mode (Esc to exit)');
      
      if (window.LayerManager) {
        window.LayerManager.close(this.container);
      }
      
      if (backdrop) {
        backdrop.remove();
      }
      
      // Restore to original parent
      if (this._origParent) {
        if (this._origNextSibling) {
          this._origParent.insertBefore(this.container, this._origNextSibling);
        } else {
          this._origParent.appendChild(this.container);
        }
        this._origParent = null;
        this._origNextSibling = null;
      }
    }
    this.adjustHeight();
  }

  renderPreview() {
    const empty = !this.textarea.value.trim() && typeof this.options.emptyAction === 'function' ? this.options.emptyAction() : null;
    if (empty) {
      this.previewDiv.innerHTML = `<div class="md-empty"><span>${htmlEsc(empty.text)}</span><button type="button" class="md-empty-btn"><ui-icon name="${htmlEsc(empty.icon || 'sparkles')}"></ui-icon>${htmlEsc(empty.label)}</button></div>`;
      this.previewDiv.querySelector('.md-empty-btn').onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (!this.textarea.disabled) empty.onClick(); };
      return;
    }
    let html = mdToHtml(this.textarea.value, descRenderOpts());
    // Replace src of ADO attachment URLs with a placeholder BEFORE setting innerHTML
    // to prevent the browser from firing unauthenticated requests (→ 401/500 redirect).
    // The real URL is stashed in data-src for hydratePreviewImages to pick up.
    html = html.replace(
      /(<img\s[^>]*?)src="(https:\/\/[^"]+\/_apis\/wit\/attachments\/[^"]+)"/gi,
      '$1src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-src="$2"'
    );
    this.previewDiv.innerHTML = html;
    hydratePreviewImages(this.previewDiv);
    if (typeof colorMentions === 'function') colorMentions(this.previewDiv);
    hydrateCodeBlocks(this.previewDiv);
  }

  handleFormat(kind) {
    switch (kind) {
      case 'bold':   return this.wrapSel('**', '**');
      case 'italic': return this.wrapSel('*', '*');
      case 'strike': return this.wrapSel('~~', '~~');
      case 'code':   return this.wrapSel('`', '`');
      case 'h':      return this.cycleHeading();
      case 'ul':     return this.prefixLines(() => '- ', true);
      case 'ol':     return this.prefixLines(i => (i + 1) + '. ', true);
      case 'quote':  return this.prefixLines(() => '> ', true);
      case 'link':   return this.insertLink();
      case 'table':  return this.insertTable();
    }
  }



  wrapSel(before, after) {
    if (!this.isEditMode) this.togglePreview(false);
    const ta = this.textarea;
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    const sel = v.slice(s, e) || 'text';
    const around = v.slice(Math.max(0, s - before.length), s) === before && v.slice(e, e + after.length) === after;
    if (around) {
      ta.value = v.slice(0, s - before.length) + sel + v.slice(e + after.length);
      ta.selectionStart = s - before.length; ta.selectionEnd = e - before.length;
    } else {
      const ins = before + sel + after;
      ta.value = v.slice(0, s) + ins + v.slice(e);
      ta.selectionStart = s + before.length; ta.selectionEnd = s + before.length + sel.length;
    }
    ta.focus(); this.fireChange();
  }

  prefixLines(getPrefix, toggleable) {
    if (!this.isEditMode) this.togglePreview(false);
    const ta = this.textarea;
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    const lsRaw = v.lastIndexOf('\n', s - 1) + 1;
    const leRaw = v.indexOf('\n', Math.max(e - 1, lsRaw));
    const lEnd = leRaw < 0 ? v.length : leRaw;
    const block = v.slice(lsRaw, lEnd);
    const lines = block.split('\n');
    let newLines;
    if (toggleable) {
      const p0 = getPrefix(0);
      const all = lines.every(l => !l.length || l.startsWith(p0));
      if (all) {
        newLines = lines.map(l => l.startsWith(p0) ? l.slice(p0.length) : l);
      } else {
        newLines = lines.map((l, i) => l.length ? getPrefix(i) + l : l);
      }
    } else {
      newLines = lines.map((l, i) => l.length ? getPrefix(i) + l : l);
    }
    const text = newLines.join('\n');
    ta.value = v.slice(0, lsRaw) + text + v.slice(lEnd);
    ta.selectionStart = lsRaw; ta.selectionEnd = lsRaw + text.length;
    ta.focus(); this.fireChange();
  }

  cycleHeading() {
    if (!this.isEditMode) this.togglePreview(false);
    const ta = this.textarea;
    const s = ta.selectionStart, v = ta.value;
    const ls = v.lastIndexOf('\n', s - 1) + 1;
    const le = v.indexOf('\n', s); const lEnd = le < 0 ? v.length : le;
    const line = v.slice(ls, lEnd);
    const m = line.match(/^(#{1,3})\s+(.*)$/);
    let next;
    if (!m) next = '# ' + line;
    else if (m[1].length === 1) next = '## ' + m[2];
    else if (m[1].length === 2) next = '### ' + m[2];
    else next = m[2];
    ta.value = v.slice(0, ls) + next + v.slice(lEnd);
    const caret = ls + next.length;
    ta.selectionStart = ta.selectionEnd = caret;
    ta.focus(); this.fireChange();
  }

  async insertLink() {
    if (!this.isEditMode) this.togglePreview(false);
    const ta = this.textarea;
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    const sel = v.slice(s, e);
    
    if (typeof customLinkPrompt !== 'function') {
      const url = prompt(MD_L('md.linkUrlPrompt', 'Link URL (https://…)'), 'https://');
      if (!url || !/^https?:\/\//i.test(url)) return;
      const linkText = sel || MD_L('md.linkText', 'link text');
      const ins = `[${linkText}](${url})`;
      ta.value = v.slice(0, s) + ins + v.slice(e);
      ta.selectionStart = s + 1; ta.selectionEnd = s + 1 + linkText.length;
      ta.focus(); this.fireChange();
      return;
    }
    
    const result = await customLinkPrompt(sel);
    if (!result) {
      ta.focus();
      return;
    }
    
    const ins = `[${result.text}](${result.url})`;
    ta.value = v.slice(0, s) + ins + v.slice(e);
    ta.selectionStart = s + 1;
    ta.selectionEnd = s + 1 + result.text.length;
    ta.focus();
    this.fireChange();
  }

  insertTable() {
    if (!this.isEditMode) this.togglePreview(false);
    const ta = this.textarea;
    const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    const tableTemplate = 
`| Header 1 | Header 2 |
| --- | --- |
| Cell 1 | Cell 2 |`;
    
    ta.value = v.slice(0, s) + tableTemplate + v.slice(e);
    ta.selectionStart = ta.selectionEnd = s + tableTemplate.length;
    ta.focus();
    this.fireChange();
  }

  insertAtCursor(text) {
    const ta = this.textarea;
    const hidden = ta.offsetParent === null;
    const s = hidden ? ta.value.length : ta.selectionStart;
    const e = hidden ? ta.value.length : ta.selectionEnd;
    const v = ta.value;
    const before = v.slice(0, s), after = v.slice(e);
    const pad = text.startsWith('!') || text.startsWith('[') ? (before.length && !before.endsWith('\n') ? '\n' : '') : '';
    const tail = text.startsWith('!') ? '\n' : '';
    const ins = pad + text + tail;
    ta.value = before + ins + after;
    const at = before.length + ins.length;
    ta.selectionStart = ta.selectionEnd = at;
    ta.focus(); this.fireChange();
  }

  setDisabled(disabled) {
    this.textarea.disabled = !!disabled;
    this.container.classList.toggle('disabled', !!disabled);
    if (disabled && this.isEditMode) this.togglePreview(true);
  }

  fireChange() {
    this.textarea.dispatchEvent(new Event('input', { bubbles: true }));
    if (!this.isEditMode) {
      this.renderPreview();
    }
  }

  triggerAttachmentUpload() {
    if (this.fileInput) {
      this.fileInput.click();
    }
  }

  async uploadFiles(files, insertIntoEditor = false) {
    if (!files || !files.length || App.state.cur == null) return;
    const wid = App.state.cur;
    for (const f of files) {
      atchState.uploading++; renderAttachments();
      let up;
      try { up = await api.uploadAttachment(f); }
      catch (e) { atchState.uploading--; renderAttachments(); setStatus(MD_L('md.uploadFailed', 'upload failed: ' + e.message, { error: e.message }), true); continue; }
      let res;
      try { res = await api.addAttachmentLink(wid, up.url, up.name, ''); }
      catch (e) { atchState.uploading--; renderAttachments(); setStatus(MD_L('md.attachFailed', 'attach failed: ' + e.message, { error: e.message }), true); continue; }
      atchState.uploading--;
      if (App.state.cur !== wid) { renderAttachments(); continue; }
      atchState.list = res.attachments || [];
      if (insertIntoEditor) {
        const md = (isImageMime(f.type) || isImageName(f.name) ? '!' : '') + `[${up.name}](${up.url})`;
        this.insertAtCursor(md);
      }
      renderAttachments();
      const nwid = (window.App && window.App.backend) ? window.App.backend.nid(wid) : wid;
      setStatus(MD_L('md.attached', '#' + nwid + ' attached ' + up.name, { id: nwid, name: up.name }));
    }
  }

  openAiMenu(start, end, anchor) {
    const ta = this.textarea;
    if (!window.AITextEditor || ta.disabled || ta.readOnly) return;
    window.AITextEditor.open({ editor: this, start, end, anchor });
  }

  // Ctrl/Cmd+J: the selection, or the whole text when nothing is selected (like the toolbar button).
  openAiMenuAtCaret() {
    const ta = this.textarea;
    const sel = ta.selectionStart !== ta.selectionEnd;
    const s = sel ? ta.selectionStart : 0;
    const end = sel ? ta.selectionEnd : ta.value.length;
    this.hideSelectionIndicator();
    const r = ta.getBoundingClientRect();
    const c = this._caretPoint(sel ? ta.selectionEnd : ta.selectionStart);
    const y = Math.max(r.top, Math.min(r.bottom, c.y));
    const x = Math.max(r.left, Math.min(r.right - 40, c.x));
    this.openAiMenu(s, end, { left: x, right: x, top: y - c.h / 2, bottom: y + c.h / 2 });
  }

  // Viewport position of a character offset, measured with an off-screen mirror of the textarea.
  _caretPoint(pos) {
    const ta = this.textarea, cs = getComputedStyle(ta), m = document.createElement('div');
    for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingLeft', 'paddingRight', 'borderTopWidth', 'borderLeftWidth', 'borderRightWidth', 'boxSizing', 'tabSize']) m.style[p] = cs[p];
    Object.assign(m.style, { position: 'fixed', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', width: ta.offsetWidth + 'px', top: '0', left: '-9999px' });
    m.textContent = ta.value.slice(0, pos);
    const sp = document.createElement('span');
    sp.textContent = '\u200b';
    m.appendChild(sp);
    document.body.appendChild(m);
    const r = ta.getBoundingClientRect();
    const pt = { x: r.left + sp.offsetLeft - ta.scrollLeft, y: r.top + sp.offsetTop - ta.scrollTop + sp.offsetHeight / 2, h: sp.offsetHeight || 16 };
    m.remove();
    return pt;
  }

  // Returns false when the range no longer holds `expected` (typed over meanwhile, or another item loaded).
  replaceRange(start, end, expected, text) {
    const ta = this.textarea;
    if (!ta.isConnected || ta.disabled || ta.value.slice(start, end) !== expected) return false;
    if (!this.isEditMode) this.togglePreview(false);
    ta.focus();
    ta.setSelectionRange(start, end);
    // insertText keeps the change on the native undo stack (Ctrl+Z) and fires `input` itself.
    if (!document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, start, end);
      this.fireChange();
    }
    ta.setSelectionRange(start, start + text.length);
    this._aiSel = { start, end: start + text.length };
    this.adjustHeight();
    return true;
  }

  // One bubble shared by every editor, so an editor that was re-rendered or closed can't leave
  // its own bubble behind.
  static _aiBubbleEl() {
    let b = MarkdownEditor._aiBubble;
    if (b) return b;
    b = MarkdownEditor._aiBubble = document.createElement('button');
    b.type = 'button';
    b.className = 'ai-selection-indicator';
    b.innerHTML = '<ui-icon name="sparkles"></ui-icon>';
    b.style.zIndex = '20100';
    b.style.display = 'none';
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const ed = b.owner, sel = ed && ed.currentSelection;
      const r = b.getBoundingClientRect();
      MarkdownEditor._hideAiBubble();
      if (!sel || !ed.textarea.isConnected || !ed.textarea.offsetParent) return;
      // Anchor spans the bubble and the selection line, so the menu opens right below the
      // selected text (or flips above the bubble) instead of covering either.
      ed.openAiMenu(sel.start, sel.end, { left: r.left, right: r.right, top: Math.min(r.top, sel.y - 10), bottom: Math.max(r.bottom, sel.y + 10) });
    });
    b.title = MD_L('md.aiEdit', 'Edit with AI');
    b.setAttribute('aria-label', b.title);
    document.body.appendChild(b);
    if (typeof App !== 'undefined' && App.icons && typeof App.icons.init === 'function') App.icons.init(b);
    // The bubble is position:fixed; anything that moves the text under it makes it stale.
    // Unrelated scrolls (and the focus-scroll right after a selection) leave it alone.
    const hide = () => MarkdownEditor._hideAiBubble();
    window.addEventListener('scroll', () => { if (b.owner && b.owner._aiTextPos() !== b.textPos) hide(); }, true);
    window.addEventListener('resize', hide);
    document.addEventListener('mousedown', (e) => { if (!b.contains(e.target)) hide(); }, true);
    return b;
  }

  static _hideAiBubble() {
    const b = MarkdownEditor._aiBubble;
    if (b) { b.style.display = 'none'; b.owner = null; }
  }

  static _aiBubbleVisible(ed) {
    const b = MarkdownEditor._aiBubble;
    return !!b && b.owner === ed && b.style.display !== 'none';
  }

  showSelectionIndicator(x, y, s, end) {
    const ta = this.textarea;
    if (!window.AITextEditor || ta.disabled || ta.readOnly || window.AITextEditor.isOpen()) return;
    this.currentSelection = { x, y, start: s, end };
    const b = MarkdownEditor._aiBubbleEl();
    b.owner = this;
    b.textPos = this._aiTextPos();
    b.title = MD_L('md.aiEdit', 'Edit with AI');
    const size = 24, m = 4;
    let top = y - 32;
    if (top < m) top = y + 12; // no room above the selection: show it below
    b.style.left = `${Math.max(m, Math.min(window.innerWidth - size - m, x - size / 2))}px`;
    b.style.top = `${Math.max(m, Math.min(window.innerHeight - size - m, top))}px`;
    b.style.display = 'flex';
  }

  _aiTextPos() {
    const ta = this.textarea, r = ta.getBoundingClientRect();
    return `${Math.round(r.left)},${Math.round(r.top)},${ta.scrollTop},${ta.scrollLeft}`;
  }

  hideSelectionIndicator() {
    const b = MarkdownEditor._aiBubble;
    if (b && b.owner === this) MarkdownEditor._hideAiBubble();
  }
}

function hydrateCodeBlocks(container) {
  if (!container) return;
  const pres = container.querySelectorAll("pre");
  pres.forEach(pre => {
    if (pre.closest(".md-code-block")) return;
    
    const rawText = pre.textContent.replace(/\n$/, '');
    
    const registry = (window.AdoLib && window.AdoLib.highlightRegistry) || {};
    const aliases = (window.AdoLib && window.AdoLib.langAliases) || {};
    const meta = (window.AdoLib && window.AdoLib.langMeta) || {};
    
    let initialLang = pre.getAttribute("data-lang") || "";
    if (initialLang) {
      initialLang = initialLang.toLowerCase();
      if (aliases[initialLang]) {
        initialLang = aliases[initialLang];
      }
    }

    const isExplicit = pre.hasAttribute("data-explicit");

    // -- build wrapper --
    const wrapper = document.createElement("div");
    wrapper.className = "md-code-block";

    // -- header bar --
    const header = document.createElement("div");
    header.className = "md-code-header";

    // left side: language indicator
    const langSide = document.createElement("span");
    langSide.className = "md-lang-indicator";

    const dot = document.createElement("span");
    dot.className = "md-lang-dot";
    const dotColor = (meta[initialLang] && meta[initialLang].color) || (meta[''] && meta[''].color) || '#8b949e';
    dot.style.background = dotColor;
    langSide.appendChild(dot);

    if (isExplicit) {
      const badge = document.createElement("span");
      badge.className = "md-lang-lbl";
      const m = meta[initialLang] || meta[''];
      badge.textContent = m ? m.label : (initialLang || 'Text');
      langSide.appendChild(badge);
    } else {
      const select = document.createElement("select");
      select.className = "md-lang-selector";
      
      const languages = [
        { value: "", label: (meta[''] && meta[''].label) || "Text" },
        ...Object.keys(registry).map(lang => ({
          value: lang,
          label: (meta[lang] && meta[lang].label) || lang
        }))
      ];
      
      languages.forEach(l => {
        const opt = document.createElement("option");
        opt.value = l.value;
        opt.textContent = l.label;
        if (l.value === initialLang) {
          opt.selected = true;
        }
        select.appendChild(opt);
      });
      langSide.appendChild(select);
    }

    header.appendChild(langSide);

    // right side: copy button
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "md-copy-btn";
    const COPY_ICON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
    const CHECK_ICON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#26a269" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
    btn.innerHTML = COPY_ICON;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      navigator.clipboard.writeText(rawText).then(() => {
        btn.innerHTML = CHECK_ICON;
        btn.classList.add("success");
        setTimeout(() => {
          btn.innerHTML = COPY_ICON;
          btn.classList.remove("success");
        }, 2000);
      }).catch(err => {
        console.error("Failed to copy code: ", err);
      });
    });

    header.appendChild(btn);

    // -- assemble: replace pre in DOM with wrapper(header + pre) --
    pre.parentNode.insertBefore(wrapper, pre);
    wrapper.appendChild(header);
    wrapper.appendChild(pre);

    // -- language change handler for auto-detected blocks --
    if (!isExplicit) {
      const select = langSide.querySelector("select");
      select.addEventListener("change", () => {
        const newLang = select.value;
        const highlightFn = (window.AdoLib && window.AdoLib.highlightCode);
        if (!highlightFn) return;

        const newColor = (meta[newLang] && meta[newLang].color) || (meta[''] && meta[''].color) || '#8b949e';
        dot.style.background = newColor;

        pre.innerHTML = highlightFn(rawText, newLang);
      });
    }
  });
}
