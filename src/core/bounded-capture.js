// Fixed-size head and circular tail avoid repeatedly copying growing log buffers.
export class BoundedCapture {
  constructor(limit) {
    this.head = Buffer.alloc(Math.ceil(limit / 2));
    this.tail = Buffer.alloc(Math.floor(limit / 2));
    this.headLength = 0;
    this.tailLength = 0;
    this.tailPosition = 0;
    this.observedBytes = 0;
  }

  append(value) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    this.observedBytes += chunk.length;
    const headBytes = Math.min(this.head.length - this.headLength, chunk.length);
    chunk.copy(this.head, this.headLength, 0, headBytes);
    this.headLength += headBytes;
    const rest = chunk.subarray(headBytes);
    if (!rest.length || !this.tail.length) return;
    if (rest.length >= this.tail.length) {
      rest.copy(this.tail, 0, rest.length - this.tail.length);
      this.tailLength = this.tail.length;
      this.tailPosition = 0;
      return;
    }
    const first = Math.min(rest.length, this.tail.length - this.tailPosition);
    rest.copy(this.tail, this.tailPosition, 0, first);
    rest.copy(this.tail, 0, first);
    this.tailPosition = (this.tailPosition + rest.length) % this.tail.length;
    this.tailLength = Math.min(this.tail.length, this.tailLength + rest.length);
  }

  buffer() {
    const tail = this.tailLength < this.tail.length
      ? this.tail.subarray(0, this.tailLength)
      : Buffer.concat([this.tail.subarray(this.tailPosition), this.tail.subarray(0, this.tailPosition)]);
    const head = this.head.subarray(0, this.headLength);
    if (this.observedBytes <= head.length + tail.length) return Buffer.concat([head, tail]);
    const marker = Buffer.from("\n[output omitted]\n").subarray(0, tail.length);
    return Buffer.concat([head, marker, tail.subarray(Math.min(marker.length, tail.length))]);
  }
}
