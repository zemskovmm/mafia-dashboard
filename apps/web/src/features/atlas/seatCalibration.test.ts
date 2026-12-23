import { expect, it } from "vitest";
import { layout, sourcePoint, trainContact } from "./seatCalibration.js";

const burst = (x: number) =>
  [-0.02, 0, 0.01, 0, 0.01].map((d) => new Float32Array([x + d, 0, 1, -1]));
it("uses median templates and held-out separation, never classifies an unknown contact as a fist", () => {
  const train = { neutral: burst(0), fist: burst(1), palm: burst(-1) };
  const check = { neutral: burst(0.04), fist: burst(0.94), palm: burst(-0.96) };
  const contact = trainContact(train, check);
  expect(contact?.(burst(0)[0]!)).toBe("neutral");
  expect(contact?.(burst(1)[0]!)).toBe("fist");
  for (const other of [-1, 0.5, 2]) expect(contact?.(burst(other)[0]!)).toBe("uncertain");
  for (const bad of [[], burst(0), burst(0.25), burst(-1)])
    expect(trainContact(train, { ...check, fist: bad })).toBeNull();
  expect(trainContact({ ...train, palm: train.fist }, check)).toBeNull();
});

const size = { width: 1920, height: 1080 };
it("maps an unmirrored or mirrored contain preview back to decoded video, not letterboxing", () => {
  for (const width of [640, 1280]) {
    const display = { x: 20, y: 60, width, height: width };
    const point = { x: 20 + width / 4, y: 60 + width / 2 };
    expect(sourcePoint(point, display, size)).toEqual({ x: 0.25, y: 0.5 });
    expect(sourcePoint(point, display, size, true)).toEqual({ x: 0.75, y: 0.5 });
    expect(sourcePoint({ ...point, y: 61 }, display, size)).toBeNull();
    expect(sourcePoint({ ...point, x: 19 }, { ...display, height: 300 }, size)).toBeNull();
  }
});
it("requires one reference and unambiguous mouth and contact zones for exactly the selected humans", () => {
  const seats = Array.from({ length: 10 }, (_, i) => i + 1);
  const boxes = Array.from({ length: 21 }, (_, i) => ({
    x: (i % 7) / 7,
    y: Math.floor(i / 7) / 3,
    width: 0.08,
    height: 0.1,
  }));
  expect(layout(seats, boxes, size)?.places.at(-1)).toEqual({
    seat: 10,
    mouth: boxes[19],
    table: boxes[20],
  });
  const nine = seats.filter((s) => s !== 7);
  expect(layout(nine, boxes.slice(0, 19), size)?.places.map((p) => p.seat)).toEqual(nine);
  for (const invalid of [[], [...nine, 5], [...nine, 11], [...nine, 0], [...nine, 1.5], nine])
    expect(layout(invalid, boxes, size)).toBeNull();
  expect(layout(seats, boxes.slice(1), size)).toBeNull();
  for (const invalid of [
    { x: -1 },
    { x: 0.99 },
    { y: NaN },
    { width: 0.001 },
    { width: 0 },
    { y: 0.99 },
    { x: 0.15 },
  ])
    expect(layout(seats, [{ ...boxes[0]!, ...invalid }, ...boxes.slice(1)], size)).toBeNull();
});
