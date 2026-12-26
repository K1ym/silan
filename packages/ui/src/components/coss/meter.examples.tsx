import { Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue } from "./meter.tsx";
export function DefaultMeter() {
  return (
    <Meter value={64}>
      <div className="flex justify-between"><MeterLabel>本机索引容量</MeterLabel><MeterValue /></div>
      <MeterTrack><MeterIndicator /></MeterTrack>
    </Meter>
  );
}
