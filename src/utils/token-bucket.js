/** Allows short bursts and limits the long-run rate. */
export class TokenBucket {
    perSecond;
    capacity;
    tokens;
    last;
    constructor(perSecond, capacity, now) {
        this.perSecond = perSecond;
        this.capacity = capacity;
        this.tokens = capacity;
        this.last = now;
    }
    take(now, amount = 1) {
        this.tokens = Math.min(this.capacity, this.tokens + (Math.max(0, now - this.last) / 1000) * this.perSecond);
        this.last = now;
        if (this.tokens < amount)
            return false;
        this.tokens -= amount;
        return true;
    }
}
//# sourceMappingURL=token-bucket.js.map