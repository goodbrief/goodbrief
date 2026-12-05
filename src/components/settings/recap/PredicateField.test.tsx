import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Predicate } from "@/lib/recapModulesApi";
import { PredicateField } from "./BindingFields";

vi.mock("@/lib/http", () => ({ http: {} }));
afterEach(cleanup);

it("retains the types of image metadata used in comparisons", () => {
  const change = vi.fn();
  function Condition() {
    const [value, setValue] = useState<Predicate>({ field: "width", op: "eq", value: 240 });
    return <PredicateField image value={value} onChange={next => { change(next); setValue(next); }} />;
  }
  render(<Condition />);
  fireEvent.change(screen.getByLabelText("Value"), { target: { value: "320" } });
  expect(change).toHaveBeenLastCalledWith({ field: "width", op: "eq", value: 320 });
  fireEvent.change(screen.getByLabelText("Operator"), { target: { value: "in" } });
  fireEvent.change(screen.getByLabelText("Values (comma-separated)"), { target: { value: "240,320" } });
  expect(change).toHaveBeenLastCalledWith({ field: "width", op: "in", value: [240, 320] });
  fireEvent.change(screen.getByLabelText("Field"), { target: { value: "portrait" } });
  fireEvent.change(screen.getByLabelText("Operator"), { target: { value: "eq" } });
  fireEvent.change(screen.getByLabelText("Value"), { target: { value: "false" } });
  expect(change).toHaveBeenLastCalledWith({ field: "portrait", op: "eq", value: false });
});
