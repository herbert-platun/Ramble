// Handy: Tipps und Einsätze sofort senden. Immer nur eine Anfrage unterwegs; was währenddessen
// dazukommt, geht gebündelt mit der nächsten raus.

/** post(): schickt den aktuellen Wunsch an den Server. onError(fehler, letzter): letzter = nichts mehr in der Schlange. */
export class Sender {
  constructor(post, onError) {
    this.post = post;
    this.onError = onError;
    this.pending = false;      // eigener Wunsch noch nicht bestätigt: der Stand des Servers zählt so lange nicht
    this.dirty = false;
    this.sending = false;
  }

  queue() {
    this.pending = this.dirty = true;
    if (!this.sending) this.run();
  }

  async run() {
    this.sending = true;
    while (this.dirty) {
      this.dirty = false;
      try { await this.post(); }
      catch (err) {
        const last = !this.dirty;
        if (last) this.pending = false;
        await this.onError(err, last);
      }
    }
    this.sending = this.pending = false;
  }
}
