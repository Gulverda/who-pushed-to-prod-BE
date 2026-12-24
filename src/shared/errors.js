/** A request the server understood and refused. The message is safe to show to the player. */
export class RequestError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = "RequestError";
    }
}
//# sourceMappingURL=errors.js.map