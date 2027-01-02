/**
 * Pintwise - Main Application Logic
 */

// Import database module
import './database.js';

const AUTH_STORAGE_KEY = 'pintwise_auth';

class PintApp {
  constructor() {
    this.db = new PintDatabase();
    this.currentView = 'pending';
    this.allEntries = [];
    this.pattern = [];
    this.patternDragging = false;
    this.patternDragPoint = null;
    this.auth = this.loadAuth();
    this.db.setToken(this.auth?.token || null);
    this.init();
  }

  get isAdmin() {
    return this.auth?.role === 'admin';
  }

  get canAdd() {
    return this.auth?.role === 'admin' || this.auth?.role === 'contributor';
  }

  loadAuth() {
    try {
      const stored = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || 'null');
      if (!stored?.token || !stored?.role) return null;
      if (typeof stored.expiresAt === 'string' && Date.parse(stored.expiresAt) <= Date.now()) {
        localStorage.removeItem(AUTH_STORAGE_KEY);
        return null;
      }
      return stored;
    } catch {
      return null;
    }
  }

  setAuth(session) {
    this.auth = session;
    this.db.setToken(session.token);
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
    } catch {
      /* private mode / storage disabled: keep session in memory */
    }
    if (session.role !== 'admin') this.dailyPhrase = null;
    this.updateAuthUI();
    this.updateCurrentView();
  }

  clearAuth() {
    this.auth = null;
    this.dailyPhrase = null;
    this.db.setToken(null);
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    this.pattern = [];
    this.patternDragging = false;
    this.patternDragPoint = null;
    const phraseEl = document.getElementById('daily-phrase');
    if (phraseEl) phraseEl.textContent = '…';
    this.updatePatternUI();
    this.updateAuthUI();
    this.updateCurrentView();
  }

  updateAuthUI() {
    const badge = document.getElementById('auth-badge');
    if (badge) {
      const label = this.isAdmin ? 'Admin' : this.canAdd ? 'Can add' : 'Read only';
      badge.textContent = label;
      badge.className = `auth-badge ${this.isAdmin ? 'admin' : this.canAdd ? 'contributor' : 'read-only'}`;
    }

    const lockBtn = document.getElementById('lock-btn');
    if (lockBtn) lockBtn.classList.toggle('hidden', !this.auth);

    const unlockGate = document.getElementById('unlock-gate');
    if (unlockGate) unlockGate.classList.toggle('hidden', this.canAdd);

    const addFormWrap = document.getElementById('add-form-wrap');
    if (addFormWrap) addFormWrap.classList.toggle('hidden', !this.canAdd);

    const adminLockedView = document.getElementById('admin-locked-view');
    if (adminLockedView) adminLockedView.classList.toggle('hidden', this.isAdmin);

    const adminUnlockedView = document.getElementById('admin-unlocked-view');
    if (adminUnlockedView) adminUnlockedView.classList.toggle('hidden', !this.isAdmin);

    if (this.isAdmin) {
      const phraseEl = document.getElementById('daily-phrase');
      if (phraseEl && this.dailyPhrase) phraseEl.textContent = this.dailyPhrase;
      if (!this.dailyPhrase) this.loadDailyPhrase();
    }
  }

  openAdminModal() {
    const modal = document.getElementById('admin-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    document.body.classList.add('modal-open');
    if (!this.isAdmin) {
      const pinInput = document.getElementById('pin-input');
      if (pinInput) setTimeout(() => pinInput.focus(), 0);
    }
  }

  closeAdminModal() {
    const modal = document.getElementById('admin-modal');
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    document.body.classList.remove('modal-open');
    this.pattern = [];
    this.patternDragging = false;
    this.patternDragPoint = null;
    this.updatePatternUI();
    const pinInput = document.getElementById('pin-input');
    if (pinInput) pinInput.value = '';
    this.updateAdminFormState();
  }

  async loadDailyPhrase() {
    if (!this.isAdmin) return;
    try {
      const data = await this.db.getDailyPhrase();
      this.dailyPhrase = data.phrase;
      const el = document.getElementById('daily-phrase');
      if (el) el.textContent = data.phrase;
    } catch (error) {
      console.error('Failed to load daily phrase:', error);
      if (error.status === 401 || error.status === 403) {
        this.clearAuth();
        this.showError('Admin session expired. Unlock again.');
      }
    }
  }

  async handlePhraseUnlock(e) {
    e.preventDefault();
    const input = document.getElementById('phrase-input');
    const phrase = input?.value.trim();
    if (!phrase) return;

    try {
      const session = await this.db.unlockWithPhrase(phrase);
      this.setAuth(session);
      if (input) input.value = '';
      this.showSuccess('Unlocked! You can add entries today.');
    } catch (error) {
      console.error('Phrase unlock failed:', error);
      this.showError(
        error.status === 401 ? 'Incorrect phrase.'
          : error.status === 429 ? (error.detail || 'Too many attempts. Try again later.')
          : error.status === 503 ? 'Write access is not configured yet.'
          : 'Could not unlock.'
      );
    }
  }

  buildPatternGrid() {
    const grid = document.getElementById('pattern-grid');
    if (!grid) return;
    grid.innerHTML = '<svg class="pattern-lines" aria-hidden="true"><polyline points=""></polyline></svg>';
    for (let n = 1; n <= 9; n++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pattern-dot';
      btn.dataset.node = String(n);
      btn.setAttribute('aria-label', `Dot ${n}`);
      // Keyboard/screen-reader activation (pointer input is handled by drag).
      btn.addEventListener('click', (e) => {
        if (e.detail !== 0) return;
        if (this.pattern[this.pattern.length - 1] !== n) {
          this.pattern.push(n);
        }
        this.updatePatternUI();
      });
      grid.appendChild(btn);
    }

    grid.addEventListener('pointerdown', (e) => this.startPatternDrag(e));
    grid.addEventListener('pointermove', (e) => this.movePatternDrag(e));
    grid.addEventListener('pointerup', (e) => this.endPatternDrag(e));
    grid.addEventListener('pointercancel', (e) => this.endPatternDrag(e));

    this.updatePatternUI();
  }

  patternGeometry() {
    const grid = document.getElementById('pattern-grid');
    if (!grid) return [];
    const gridRect = grid.getBoundingClientRect();
    return Array.from(grid.querySelectorAll('.pattern-dot')).map(dot => {
      const rect = dot.getBoundingClientRect();
      return {
        node: Number(dot.dataset.node),
        radius: rect.width / 2,
        x: rect.left + rect.width / 2 - gridRect.left,
        y: rect.top + rect.height / 2 - gridRect.top,
      };
    });
  }

  eventPoint(e, grid) {
    const rect = grid.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  dotAtPoint(point, geometry) {
    let nearest = null;
    let bestDistance = Infinity;
    for (const dot of geometry) {
      const distance = Math.hypot(point.x - dot.x, point.y - dot.y);
      if (distance <= dot.radius * 1.15 && distance < bestDistance) {
        bestDistance = distance;
        nearest = dot;
      }
    }
    return nearest;
  }

  startPatternDrag(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const grid = e.currentTarget;
    const point = this.eventPoint(e, grid);
    const hit = this.dotAtPoint(point, this.patternGeometry());
    if (!hit) return;
    e.preventDefault();
    this.patternDragging = true;
    this.patternDragPoint = point;
    try {
      grid.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture not available */
    }
    if (this.pattern[this.pattern.length - 1] !== hit.node) {
      this.pattern.push(hit.node);
    }
    this.updatePatternUI();
  }

  movePatternDrag(e) {
    if (!this.patternDragging) return;
    e.preventDefault();
    const grid = e.currentTarget;
    const point = this.eventPoint(e, grid);
    this.patternDragPoint = point;
    const hit = this.dotAtPoint(point, this.patternGeometry());
    if (hit && this.pattern[this.pattern.length - 1] !== hit.node) {
      this.pattern.push(hit.node);
    }
    this.updatePatternUI();
  }

  endPatternDrag(e) {
    if (!this.patternDragging) return;
    this.patternDragging = false;
    this.patternDragPoint = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    this.updatePatternUI();
  }

  updatePatternUI() {
    const grid = document.getElementById('pattern-grid');
    if (grid) {
      grid.querySelectorAll('.pattern-dot').forEach(dot => {
        const node = Number(dot.dataset.node);
        const visits = [];
        this.pattern.forEach((value, i) => {
          if (value === node) visits.push(i + 1);
        });
        const selected = visits.length > 0;
        dot.classList.toggle('selected', selected);
        dot.textContent = selected ? String(visits[visits.length - 1]) : '';
        dot.setAttribute('aria-pressed', selected ? 'true' : 'false');
        dot.setAttribute(
          'aria-label',
          selected
            ? `Dot ${node}, step${visits.length > 1 ? 's' : ''} ${visits.join(', ')}`
            : `Dot ${node}`
        );
      });

      const geometry = this.patternGeometry();
      const polyline = grid.querySelector('.pattern-lines polyline');
      const svg = grid.querySelector('.pattern-lines');
      if (polyline && svg) {
        const rect = grid.getBoundingClientRect();
        svg.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
        const points = this.pattern
          .map(node => geometry.find(dot => dot.node === node))
          .filter(Boolean)
          .map(dot => `${dot.x},${dot.y}`);
        if (this.patternDragging && this.patternDragPoint) {
          points.push(`${this.patternDragPoint.x},${this.patternDragPoint.y}`);
        }
        polyline.setAttribute('points', points.join(' '));
      }
    }
    const status = document.getElementById('pattern-status');
    if (status) {
      status.textContent = this.pattern.length === 0
        ? 'Drag through at least 4 steps — you can revisit dots'
        : `${this.pattern.length} step${this.pattern.length === 1 ? '' : 's'} selected: ${this.pattern.join(' → ')}`;
    }
    this.updateAdminFormState();
  }

  updateAdminFormState() {
    const pinInput = document.getElementById('pin-input');
    const pin = (pinInput?.value || '').trim();
    const submit = document.getElementById('admin-submit');
    if (submit) {
      submit.disabled = !/^\d{6}$/.test(pin) || this.pattern.length < 4;
    }
  }

  async handleAdminUnlock(e) {
    e.preventDefault();
    const input = document.getElementById('pin-input');
    const pin = input?.value.trim();
    if (!/^\d{6}$/.test(pin || '')) {
      this.showError('Enter the 6-digit admin PIN.');
      return;
    }
    if (this.pattern.length < 4) {
      this.showError('Draw at least 4 steps.');
      return;
    }

    try {
      const session = await this.db.unlockAdmin(pin, this.pattern);
      this.setAuth(session);
      this.pattern = [];
      this.updatePatternUI();
      if (input) input.value = '';
      this.updateAdminFormState();
      this.showSuccess('Admin unlocked!');
    } catch (error) {
      console.error('Admin unlock failed:', error);
      this.pattern = [];
      this.updatePatternUI();
      if (input) input.value = '';
      this.updateAdminFormState();
      this.showError(
        error.status === 401 ? 'Incorrect PIN or pattern.'
          : error.status === 429 ? (error.detail || 'Too many attempts. Try again later.')
          : error.status === 503 ? 'Admin access is not configured yet.'
          : 'Could not unlock admin.'
      );
    }
  }

  async copyDailyPhrase() {
    if (!this.dailyPhrase) return;
    try {
      await navigator.clipboard.writeText(this.dailyPhrase);
      this.showSuccess('Phrase copied!');
    } catch {
      this.showError('Could not copy phrase.');
    }
  }

  async init() {
    try {
      // Setup event listeners first (before database operations)
      this.setupEventListeners();

      // Load initial data
      await this.loadData();

      // Show initial view
      this.showView('pending');
    } catch (error) {
      console.error('Failed to initialize app:', error);

      // Even if database fails, set up event listeners so navigation works
      try {
        this.setupEventListeners();
        this.showView('pending');
      } catch (fallbackError) {
        console.error('Critical error - even fallback failed:', fallbackError);
      }

      this.showError('Failed to initialize app. Running in limited mode.');
    }
  }

  setupEventListeners() {
    // Navigation
    const navButtons = document.querySelectorAll('.nav-btn');

    navButtons.forEach((btn, index) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const view = e.target.dataset.view;
        this.showView(view);
      });
    });

    // Add pint form
    const addForm = document.getElementById('add-pint-form');
    if (addForm) {
      addForm.addEventListener('submit', (e) => this.handleAddPint(e));
    }

    // Search functionality
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => this.handleSearch(e.target.value));
    }

    // Refresh button
    const refreshBtn = document.getElementById('refresh-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => this.loadData());
    }

    // Auth: daily phrase unlock
    const phraseForm = document.getElementById('phrase-form');
    if (phraseForm) {
      phraseForm.addEventListener('submit', (e) => this.handlePhraseUnlock(e));
    }

    // Auth: admin modal + PIN/pattern unlock
    this.buildPatternGrid();
    const adminBtn = document.getElementById('admin-btn');
    if (adminBtn) {
      adminBtn.addEventListener('click', () => this.openAdminModal());
    }
    const gateAdminBtn = document.getElementById('gate-admin-btn');
    if (gateAdminBtn) {
      gateAdminBtn.addEventListener('click', () => this.openAdminModal());
    }
    const modalClose = document.getElementById('admin-modal-close');
    if (modalClose) {
      modalClose.addEventListener('click', () => this.closeAdminModal());
    }
    const modal = document.getElementById('admin-modal');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal || e.target.dataset.modalClose !== undefined) {
          this.closeAdminModal();
        }
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeAdminModal();
    });
    const adminForm = document.getElementById('admin-form');
    if (adminForm) {
      adminForm.addEventListener('submit', (e) => this.handleAdminUnlock(e));
    }
    const pinInput = document.getElementById('pin-input');
    if (pinInput) {
      pinInput.addEventListener('input', () => this.updateAdminFormState());
    }
    const patternClear = document.getElementById('pattern-clear');
    if (patternClear) {
      patternClear.addEventListener('click', () => {
        this.pattern = [];
        this.patternDragging = false;
        this.patternDragPoint = null;
        this.updatePatternUI();
      });
    }
    const modalLock = document.getElementById('admin-modal-lock');
    if (modalLock) {
      modalLock.addEventListener('click', () => {
        this.clearAuth();
        this.closeAdminModal();
        this.showSuccess('Locked. Now read-only.');
      });
    }

    // Auth: lock / copy phrase
    const lockBtn = document.getElementById('lock-btn');
    if (lockBtn) {
      lockBtn.addEventListener('click', () => this.clearAuth());
    }
    const copyPhraseBtn = document.getElementById('copy-phrase-btn');
    if (copyPhraseBtn) {
      copyPhraseBtn.addEventListener('click', () => this.copyDailyPhrase());
    }

    this.updateAuthUI();
  }

  async loadData() {
    try {
      this.showLoading(true);
      // Always load all entries for stats and balances calculation
      this.allEntries = await this.db.getAllPints();
      this.updateCurrentView();
      this.updateStats();
    } catch (error) {
      console.error('Failed to load data:', error);
      this.showError('Failed to load data from database.');
    } finally {
      this.showLoading(false);
    }
  }

  showView(viewName) {
    // Update navigation
    const navButtons = document.querySelectorAll('.nav-btn');
    navButtons.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    // Update view content
    const views = document.querySelectorAll('.view');
    views.forEach(view => {
      const shouldShow = view.classList.contains(`${viewName}-view`);
      view.classList.toggle('hidden', !shouldShow);
    });

    this.currentView = viewName;
    this.updateCurrentView();
  }

  updateCurrentView() {
    switch (this.currentView) {
      case 'pending':
        this.renderPendingPints();
        break;
      case 'all':
        this.renderAllPints();
        break;
      case 'balances':
        this.renderNetBalances();
        break;
      case 'add':
        // Add form is already rendered in HTML
        break;
    }
  }

  renderPendingPints() {
    const container = document.getElementById('pending-list');
    if (!container) return;

    const pendingEntries = this.allEntries.filter(entry => entry.status === 'pending');

    if (pendingEntries.length === 0) {
      container.innerHTML = '<div class="empty-state">No pending pints! 🍺</div>';
      return;
    }

    container.innerHTML = pendingEntries.map(entry => `
      <div class="pint-entry" data-id="${entry.id}">
        <div class="pint-info">
          <div class="pint-people">
            ${this.avatar(entry.debtor)} <strong>${this.escapeHtml(entry.debtor)}</strong> owes
            ${this.avatar(entry.creditor)} <strong>${this.escapeHtml(entry.creditor)}</strong>
          </div>
          <div class="pint-details">
            ${entry.amount} pint${entry.amount !== 1 ? 's' : ''}
            ${entry.description ? ` - ${this.escapeHtml(entry.description)}` : ''}
          </div>
          <div class="pint-date">${this.formatDate(entry.date_created)}</div>
        </div>
        ${this.renderEntryActions(entry)}
      </div>
    `).join('');
  }

  renderEntryActions(entry) {
    if (!this.isAdmin && !entry.can_delete) return '';
    return `
        <div class="pint-actions">
          ${this.isAdmin ? `
          <button class="btn btn-success" onclick="app.markAsPaid(${entry.id})">
            Mark Paid
          </button>` : ''}
          ${this.isAdmin || entry.can_delete ? `
          <button class="btn btn-danger" onclick="app.deletePint(${entry.id})">
            Delete
          </button>` : ''}
        </div>`;
  }

  renderAllPints() {
    const container = document.getElementById('all-list');
    if (!container) return;

    if (this.allEntries.length === 0) {
      container.innerHTML = '<div class="empty-state">No pint entries yet! Add some above. 🍺</div>';
      return;
    }

    container.innerHTML = this.allEntries.map(entry => `
      <div class="pint-entry ${entry.status}" data-id="${entry.id}">
        <div class="pint-info">
          <div class="pint-people">
            ${this.avatar(entry.debtor)} <strong>${this.escapeHtml(entry.debtor)}</strong> owes
            ${this.avatar(entry.creditor)} <strong>${this.escapeHtml(entry.creditor)}</strong>
          </div>
          <div class="pint-details">
            ${entry.amount} pint${entry.amount !== 1 ? 's' : ''}
            ${entry.description ? ` - ${this.escapeHtml(entry.description)}` : ''}
          </div>
          <div class="pint-date">
            Created: ${this.formatDate(entry.date_created)}
            ${entry.date_paid ? ` | Paid: ${this.formatDate(entry.date_paid)}` : ''}
          </div>
        </div>
        <div class="pint-status">
          <span class="status-badge ${entry.status}">${entry.status}</span>
        </div>
      </div>
    `).join('');
  }

  renderNetBalances() {
    const container = document.getElementById('balances-list');
    if (!container) return;

    const netBalances = this.db.calculateNetBalances(this.allEntries);

    if (netBalances.length === 0) {
      container.innerHTML = '<div class="empty-state">All debts are settled! 🎉</div>';
      return;
    }

    container.innerHTML = netBalances.map(balance => `
      <div class="balance-entry">
        <div class="balance-info">
          ${this.avatar(balance.debtor)} <strong>${this.escapeHtml(balance.debtor)}</strong> owes
          ${this.avatar(balance.creditor)} <strong>${this.escapeHtml(balance.creditor)}</strong>
        </div>
        <div class="balance-amount">
          ${balance.amount.toFixed(1)} pint${balance.amount !== 1 ? 's' : ''}
        </div>
      </div>
    `).join('');
  }

  async handleAddPint(e) {
    e.preventDefault();

    const formData = new FormData(e.target);
    const debtor = formData.get('debtor').trim();
    const creditor = formData.get('creditor').trim();
    const description = formData.get('description').trim();
    const amount = parseFloat(formData.get('amount')) || 1.0;

    if (!debtor || !creditor) {
      this.showError('Please enter both debtor and creditor names.');
      return;
    }

    if (debtor === creditor) {
      this.showError('Debtor and creditor cannot be the same person.');
      return;
    }

    try {
      this.showLoading(true);
      await this.db.addPintEntry(debtor, creditor, description, amount);

      // Reset form
      e.target.reset();

      // Reload data and show pending view
      await this.loadData();
      this.showView('pending');

      this.showSuccess('Pint entry added successfully!');
    } catch (error) {
      console.error('Failed to add pint:', error);
      if (this.handleAuthError(error)) return;
      this.showError('Failed to add pint entry.');
    } finally {
      this.showLoading(false);
    }
  }

  async markAsPaid(id) {
    if (!confirm('Mark this pint as paid?')) return;

    try {
      this.showLoading(true);
      const success = await this.db.markPintAsPaid(id);

      if (success) {
        await this.loadData();
        this.showSuccess('Pint marked as paid!');
      } else {
        this.showError('Failed to mark pint as paid.');
      }
    } catch (error) {
      console.error('Failed to mark as paid:', error);
      if (this.handleAuthError(error)) return;
      this.showError('Failed to mark pint as paid.');
    } finally {
      this.showLoading(false);
    }
  }

  async deletePint(id) {
    if (!confirm('Delete this pint entry? This cannot be undone.')) return;

    try {
      this.showLoading(true);
      const success = await this.db.deletePintEntry(id);

      if (success) {
        await this.loadData();
        this.showSuccess('Pint entry deleted!');
      } else {
        this.showError('Failed to delete pint entry.');
      }
    } catch (error) {
      console.error('Failed to delete pint:', error);
      if (this.handleAuthError(error)) return;
      this.showError('Failed to delete pint entry.');
    } finally {
      this.showLoading(false);
    }
  }

  handleAuthError(error) {
    if (error?.status === 401) {
      this.clearAuth();
      this.showError(error.detail || 'Access expired. Unlock again.');
      return true;
    }
    if (error?.status === 403) {
      this.showError(error.detail || 'You do not have permission to do that.');
      return true;
    }
    return false;
  }

  handleSearch(query) {
    const searchTerm = query.toLowerCase().trim();

    if (!searchTerm) {
      this.updateCurrentView();
      return;
    }

    const filteredEntries = this.allEntries.filter(entry =>
      entry.debtor.toLowerCase().includes(searchTerm) ||
      entry.creditor.toLowerCase().includes(searchTerm) ||
      (entry.description && entry.description.toLowerCase().includes(searchTerm))
    );

    // Update the current view with filtered results
    this.renderFilteredResults(filteredEntries);
  }

  renderFilteredResults(entries) {
    const container = this.getCurrentViewContainer();
    if (!container) return;

    if (entries.length === 0) {
      container.innerHTML = '<div class="empty-state">No matching entries found.</div>';
      return;
    }

    // Render based on current view
    if (this.currentView === 'pending') {
      const pendingEntries = entries.filter(entry => entry.status === 'pending');
      this.renderEntriesInContainer(container, pendingEntries, 'pending');
    } else if (this.currentView === 'all') {
      this.renderEntriesInContainer(container, entries, 'all');
    }
  }

  getCurrentViewContainer() {
    switch (this.currentView) {
      case 'pending': return document.getElementById('pending-list');
      case 'all': return document.getElementById('all-list');
      case 'balances': return document.getElementById('balances-list');
      default: return null;
    }
  }

  renderEntriesInContainer(container, entries, type) {
    if (type === 'pending') {
      container.innerHTML = entries.map(entry => `
        <div class="pint-entry" data-id="${entry.id}">
          <div class="pint-info">
            <div class="pint-people">
              ${this.avatar(entry.debtor)} <strong>${this.escapeHtml(entry.debtor)}</strong> owes
              ${this.avatar(entry.creditor)} <strong>${this.escapeHtml(entry.creditor)}</strong>
            </div>
            <div class="pint-details">
              ${entry.amount} pint${entry.amount !== 1 ? 's' : ''}
              ${entry.description ? ` - ${this.escapeHtml(entry.description)}` : ''}
            </div>
            <div class="pint-date">${this.formatDate(entry.date_created)}</div>
          </div>
          ${this.renderEntryActions(entry)}
        </div>
      `).join('');
    } else {
      container.innerHTML = entries.map(entry => `
        <div class="pint-entry ${entry.status}" data-id="${entry.id}">
          <div class="pint-info">
            <div class="pint-people">
              ${this.avatar(entry.debtor)} <strong>${this.escapeHtml(entry.debtor)}</strong> owes
              ${this.avatar(entry.creditor)} <strong>${this.escapeHtml(entry.creditor)}</strong>
            </div>
            <div class="pint-details">
              ${entry.amount} pint${entry.amount !== 1 ? 's' : ''}
              ${entry.description ? ` - ${this.escapeHtml(entry.description)}` : ''}
            </div>
            <div class="pint-date">
              Created: ${this.formatDate(entry.date_created)}
              ${entry.date_paid ? ` | Paid: ${this.formatDate(entry.date_paid)}` : ''}
            </div>
          </div>
          <div class="pint-status">
            <span class="status-badge ${entry.status}">${entry.status}</span>
          </div>
        </div>
      `).join('');
    }
  }

  updateStats() {
    const totalPints = this.allEntries.reduce((sum, entry) => sum + entry.amount, 0);
    const pendingPints = this.allEntries
      .filter(entry => entry.status === 'pending')
      .reduce((sum, entry) => sum + entry.amount, 0);
    const paidPints = totalPints - pendingPints;

    // Update stats in header if elements exist
    const totalElement = document.getElementById('total-pints');
    const pendingElement = document.getElementById('pending-pints');
    const paidElement = document.getElementById('paid-pints');

    if (totalElement) totalElement.textContent = totalPints.toFixed(1);
    if (pendingElement) pendingElement.textContent = pendingPints.toFixed(1);
    if (paidElement) paidElement.textContent = paidPints.toFixed(1);
  }

  showLoading(show) {
    const loader = document.getElementById('loading');
    if (loader) {
      loader.classList.toggle('hidden', !show);
    }
  }

  showError(message) {
    this.showMessage(message, 'error');
  }

  showSuccess(message) {
    this.showMessage(message, 'success');
  }

  showMessage(message, type) {
    // Remove existing messages
    document.querySelectorAll('.message').forEach(msg => msg.remove());

    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${type}`;
    messageDiv.textContent = message;

    document.body.appendChild(messageDiv);

    // Auto-remove after 3 seconds
    setTimeout(() => {
      messageDiv.remove();
    }, 3000);
  }

  formatDate(dateString) {
    const date = new Date(dateString);
    return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
  }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  avatar(name) {
    const safe = (name || '').trim();
    const initial = safe ? safe.charAt(0).toUpperCase() : '?';
    let hash = 0;
    for (let i = 0; i < safe.length; i++) {
      hash = (hash * 31 + safe.charCodeAt(i)) >>> 0;
    }
    return `<span class="avatar" style="--h:${hash % 360}">${this.escapeHtml(initial)}</span>`;
  }
}

// Initialize app when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
  window.app = new PintApp();
});
