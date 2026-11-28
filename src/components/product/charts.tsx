import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { money } from "@/lib/format";

const tooltipStyle = {
  background: "#202224",
  border: "1px solid #3a3d3f",
  borderRadius: "4px",
  color: "#f4f4ef",
  fontFamily: "JetBrains Mono, monospace",
  fontSize: "12px",
};

export function PerformanceChart({ data, currency }: { data: Array<{ date: string; spend: number; revenue: number; operatingCost: number }>; currency: string }) {
  return (
    <div className="chart-wrap" aria-label="Daily spend, revenue and operating cost chart">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="revenueFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#25e4d1" stopOpacity={0.28} /><stop offset="100%" stopColor="#25e4d1" stopOpacity={0} /></linearGradient>
          </defs>
          <CartesianGrid stroke="#343638" strokeDasharray="2 6" vertical={false} />
          <XAxis dataKey="date" tickFormatter={(value: string) => value.slice(5)} stroke="#777d7d" tickLine={false} axisLine={false} fontSize={11} minTickGap={28} />
          <YAxis tickFormatter={(value: number) => money(value, currency, true)} stroke="#777d7d" tickLine={false} axisLine={false} fontSize={11} width={58} />
          <Tooltip contentStyle={tooltipStyle} formatter={(value) => money(Number(value), currency)} labelStyle={{ color: "#25e4d1" }} />
          <Area type="monotone" dataKey="revenue" name="Warehouse revenue" stroke="#25e4d1" fill="url(#revenueFill)" strokeWidth={2} dot={false} />
          <Area type="monotone" dataKey="spend" name="Media spend" stroke="#f0a66a" fill="transparent" strokeWidth={1.5} dot={false} />
          <Area type="monotone" dataKey="operatingCost" name="Operating cost" stroke="#9b9ded" fill="transparent" strokeWidth={1.2} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ChannelChart({ data, currency }: { data: Array<{ channel: string; revenue: number }>; currency: string }) {
  const colors = ["#25e4d1", "#f0a66a", "#9b9ded", "#78b88a", "#d6d0bc", "#d27979"];
  return (
    <div className="channel-chart" aria-label="Revenue share by channel chart">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} dataKey="revenue" nameKey="channel" innerRadius="62%" outerRadius="88%" paddingAngle={2} stroke="none">
            {data.map((entry, index) => <Cell key={entry.channel} fill={colors[index % colors.length]} />)}
          </Pie>
          <Tooltip contentStyle={tooltipStyle} formatter={(value) => money(Number(value), currency)} />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ContributionChart({ data, currency }: { data: Array<{ name: string; netContribution: number }>; currency: string }) {
  return (
    <div className="chart-wrap" aria-label="Net contribution comparison chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 12, bottom: 4, left: 12 }}>
          <CartesianGrid stroke="#343638" strokeDasharray="2 6" horizontal={false} />
          <XAxis type="number" tickFormatter={(value: number) => money(value, currency, true)} stroke="#777d7d" tickLine={false} axisLine={false} fontSize={11} />
          <YAxis type="category" dataKey="name" width={100} stroke="#a9adaa" tickLine={false} axisLine={false} fontSize={11} />
          <Tooltip contentStyle={tooltipStyle} formatter={(value) => money(Number(value), currency)} />
          <Bar dataKey="netContribution" name="Net contribution" fill="#25e4d1" radius={[0, 2, 2, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
