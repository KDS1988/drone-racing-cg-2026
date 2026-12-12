/* Библиотека профайлов хранится отдельно от состояния эфира. */
(function () {
  'use strict';

  function setPath(node, parts, value) {
    if (!parts.length) return value;
    var key = parts[0];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return node;
    var next = Object.assign({}, node);
    var child = setPath(next[key], parts.slice(1), value);
    if (child == null) delete next[key];
    else next[key] = child;
    return next;
  }
  function apply(node, changes, prefix) {
    Object.keys(changes).forEach(function (path) {
      node = setPath(node, (prefix + path).split('/').filter(Boolean), changes[path]);
    });
    return node;
  }

  function RoomProfiles(url, onChange, legacy, onMigrated) {
    this.url = url;
    this.onChange = onChange;
    this.legacy = legacy;
    this.onMigrated = onMigrated;
    this.remote = {};
    this.pending = {};
    this.callbacks = [];
    this.snapshotVersion = 0;
    this.ready = false;
    this.connect();
    this.loadInitial();
  }
  RoomProfiles.prototype.view = function () {
    var data = this.inFlight ? apply(this.remote, this.inFlight.changes, '') : this.remote;
    return apply(data, this.pending, '');
  };
  RoomProfiles.prototype.connect = function () {
    var self = this;
    var events = this.events = new EventSource(this.url);
    function receive(event) {
      try {
        var msg = JSON.parse(event.data);
        var path = msg.path.split('/').filter(Boolean);
        var data = event.type === 'put' ? setPath(self.remote, path, msg.data) :
          apply(self.remote, msg.data || {}, msg.path.replace(/\/$/, '') + '/');
        self.remote = data || {};
        self.snapshotVersion++;
        self.connected = true;
        if (self.error === 'Нет доступа к профайлам комнаты') self.error = '';
        if (self.inFlight && self.remote.change === self.inFlight.id) {
          self.inFlight.seen = true;
          if (self.inFlight.resolve) self.inFlight.resolve();
        }
        if (!self.ready && !self.initializing && !path.length && event.type === 'put') {
          if (self.acceptInitial(msg.data)) return;
        }
        self.onChange();
      } catch (e) {
        self.error = 'Не удалось прочитать профайлы комнаты';
        self.onChange();
      }
    }
    events.addEventListener('put', receive);
    events.addEventListener('patch', receive);
    function denied() {
      self.connected = false;
      self.error = 'Нет доступа к профайлам комнаты';
      self.onChange();
    }
    events.addEventListener('cancel', denied);
    events.addEventListener('auth_revoked', denied);
    events.onerror = function () {
      self.connected = false;
      self.onChange();
      if (events.readyState === EventSource.CLOSED) {
        events.close();
        setTimeout(function () { self.connect(); }, 3500);
      }
    };
  };
  RoomProfiles.prototype.acceptInitial = function (data) {
    this.remote = data || {};
    this.connected = true;
    this.error = '';
    if (data == null && this.legacy) { this.migrate(); return true; }
    this.ready = true;
    return false;
  };
  RoomProfiles.prototype.loadInitial = function () {
    var self = this;
    setTimeout(function () {
      if (self.ready || self.initializing) return;
      self.request('GET').then(function (result) {
        if (self.ready || self.initializing) return;
        if (!self.acceptInitial(result.data)) self.onChange();
      }, function () {
        if (self.ready || self.initializing) return;
        self.error = 'Не удалось загрузить профайлы комнаты. Повторяем подключение…';
        self.onChange();
        self.loadInitial();
      });
    }, 3500);
  };
  RoomProfiles.prototype.request = function (method, body, headers) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 45000);
    return fetch(this.url, {
      method: method, signal: controller.signal, cache: 'no-store',
      headers: body === undefined ? headers : Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: body === undefined ? undefined : JSON.stringify(body)
    }).then(function (response) {
      if (!response.ok && response.status !== 412) throw new Error('HTTP ' + response.status);
      return response.json().then(function (data) { return { data: data, conflict: response.status === 412 }; });
    }).finally(function () { clearTimeout(timer); });
  };
  RoomProfiles.prototype.migrate = function () {
    var self = this;
    var before = this.snapshotVersion;
    this.initializing = true;
    this.error = '';
    this.onChange();
    this.request('PUT', this.legacy, { 'If-Match': 'null_etag' }).then(function (result) {
      if (self.snapshotVersion === before) self.remote = result.data || {};
      if (!result.conflict) self.migrated();
      self.ready = true;
    }).catch(function () {
      self.error = 'Не удалось перенести профайлы из этого браузера';
      self.ready = true;
    }).finally(function () { self.initializing = false; self.onChange(); });
  };
  RoomProfiles.prototype.migrated = function () {
    this.legacy = null;
    this.onMigrated();
  };
  RoomProfiles.prototype.queue = function (changes, onSaved) {
    var pending = this.pending;
    Object.keys(changes).forEach(function (key) {
      var parent = Object.keys(pending).find(function (path) { return key.indexOf(path + '/') === 0; });
      if (parent) {
        pending[parent] = setPath(pending[parent], key.slice(parent.length + 1).split('/'), changes[key]);
      } else {
        Object.keys(pending).forEach(function (path) {
          if (path.indexOf(key + '/') === 0) delete pending[path];
        });
        pending[key] = changes[key];
      }
    });
    if (onSaved) this.callbacks.push(onSaved);
    clearTimeout(this.timer);
    this.timer = setTimeout(this.flush.bind(this), 250);
  };
  RoomProfiles.prototype.busy = function () {
    return !!this.inFlight || Object.keys(this.pending).length > 0;
  };
  RoomProfiles.prototype.flush = function () {
    if (this.inFlight || !Object.keys(this.pending).length) return;
    var self = this;
    var batch = this.inFlight = {
      changes: this.pending, callbacks: this.callbacks, id: Date.now() + '-' + Math.random().toString(36).slice(2)
    };
    this.pending = {};
    this.callbacks = [];
    this.onChange();
    this.request('PATCH', Object.assign({ version: 1, change: batch.id }, batch.changes)).then(function () {
      if (batch.seen) return;
      return new Promise(function (resolve) {
        var timer = setTimeout(function () {
          var before = self.snapshotVersion;
          self.request('GET').then(function (result) {
            if (self.snapshotVersion === before) self.remote = result.data || {};
          }, function () {
            if (!batch.seen) self.remote = apply(self.remote, batch.changes, '');
          }).then(resolve);
        }, 1200);
        batch.resolve = function () { clearTimeout(timer); resolve(); };
      });
    }).then(function () {
      self.error = '';
      batch.callbacks.forEach(function (onSaved) { onSaved(); });
    }, function () {
      var newer = self.pending;
      self.pending = batch.changes;
      self.callbacks = batch.callbacks.concat(self.callbacks);
      self.queue(newer);
      self.error = 'Профайлы ожидают отправки в комнату';
    }).finally(function () {
      clearTimeout(self.timer);
      self.inFlight = null;
      if (Object.keys(self.pending).length) self.timer = setTimeout(self.flush.bind(self), self.error ? 3500 : 0);
      self.onChange();
    });
  };
  window.CGRoomProfiles = RoomProfiles;
})();
