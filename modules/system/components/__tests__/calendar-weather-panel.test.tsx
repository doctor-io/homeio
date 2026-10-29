/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { weatherRef } = vi.hoisted(() => ({
  weatherRef: { current: {} as Record<string, unknown> },
}));

vi.mock("@/modules/system/hooks/useCurrentWeather", () => ({
  useCurrentWeather: () => weatherRef.current,
}));

import { CalendarWeatherPanel } from "@/modules/system/components/calendar-weather-panel";

describe("CalendarWeatherPanel without weather", () => {
  it("says there is no location and offers to set one", () => {
    weatherRef.current = { data: undefined, isError: false, hasLocation: false, locationPending: false };
    const onSetLocation = vi.fn();
    render(<CalendarWeatherPanel onSetLocation={onSetLocation} />);

    expect(screen.getByText("No weather yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set a location" }));
    expect(onSetLocation).toHaveBeenCalledOnce();
  });

  it("says the weather service could not be reached", () => {
    weatherRef.current = { data: undefined, isError: true, hasLocation: true, locationPending: false };
    render(<CalendarWeatherPanel />);

    expect(screen.getByText("Weather unavailable")).toBeTruthy();
  });

  it("shows nothing alarming while the location is still coming", () => {
    weatherRef.current = { data: undefined, isError: false, hasLocation: false, locationPending: true };
    render(<CalendarWeatherPanel />);

    expect(screen.queryByText("No weather yet")).toBeNull();
  });
});
