import { Bar, BarChart, XAxis } from "recharts";

export function Opens({ days }) {
  return (
    <BarChart width={480} height={200} data={days}>
      <XAxis dataKey="day" />
      <Bar dataKey="opens" />
    </BarChart>
  );
}
