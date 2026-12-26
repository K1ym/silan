import { Slider, SliderValue } from "./slider.tsx";
export function DefaultSlider() {
  return <Slider defaultValue={50} max={100}><SliderValue /></Slider>;
}
