import React from "react";
import { Text, View } from "react-native";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import type {
  AfterburnerDailyChartPoint,
  AfterburnerSignalHistoryEntry,
} from "@workspace/api-client-react";
import type { ColorScheme } from "@/constants/colors";

const HEIGHT = 232;
const PAD = { top: 16, right: 45, bottom: 30, left: 4 };

interface Props {
  width: number;
  points: AfterburnerDailyChartPoint[];
  signals: AfterburnerSignalHistoryEntry[];
  colors: ColorScheme;
}

function formatPrice(value: number) {
  return `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function formatDate(value: string) {
  const parsed = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(parsed.getTime())
    ? parsed.toLocaleDateString([], { month: "short", year: "2-digit", timeZone: "UTC" })
    : value;
}

export function AfterburnerStrategyChart({ width, points, signals, colors }: Props) {
  if (points.length < 2) return null;
  const chartWidth = Math.max(width - PAD.left - PAD.right, 1);
  const chartHeight = HEIGHT - PAD.top - PAD.bottom;
  const xStep = chartWidth / (points.length - 1);
  const values = points.flatMap((point) => [point.closePrice, point.sma100]);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const padding = Math.max((rawMax - rawMin) * 0.12, rawMax * 0.005);
  const minPrice = rawMin - padding;
  const maxPrice = rawMax + padding;
  const priceRange = maxPrice - minPrice || 1;
  const xForIndex = (index: number) => PAD.left + xStep * index;
  const yForPrice = (price: number) => (
    PAD.top + chartHeight - ((price - minPrice) / priceRange) * chartHeight
  );
  const closePath = points
    .map((point, index) => `${index === 0 ? "M" : "L"}${xForIndex(index).toFixed(1)},${yForPrice(point.closePrice).toFixed(1)}`)
    .join(" ");
  const smaPath = points
    .map((point, index) => `${index === 0 ? "M" : "L"}${xForIndex(index).toFixed(1)},${yForPrice(point.sma100).toFixed(1)}`)
    .join(" ");
  const pointIndex = new Map(points.map((point, index) => [point.sessionDate, index]));
  const markers = signals.flatMap((signal) => {
    const index = pointIndex.get(signal.confirmationSession);
    return index == null ? [] : [{ signal, index }];
  });
  const gridLines = [0, 0.5, 1].map((fraction) => {
    const price = maxPrice - priceRange * fraction;
    return { price, y: PAD.top + chartHeight * fraction };
  });

  return (
    <View testID="afterburner1-voo-chart" accessibilityLabel="VOO completed daily closes with SMA100 and historical signal markers">
      <Svg width={width} height={HEIGHT}>
        {gridLines.map(({ price, y }) => (
          <React.Fragment key={price}>
            <Line
              x1={PAD.left}
              y1={y}
              x2={PAD.left + chartWidth}
              y2={y}
              stroke={colors.border}
              strokeOpacity={0.28}
              strokeWidth={1}
            />
            <SvgText
              x={PAD.left + chartWidth + 4}
              y={y + 3}
              fontSize={9}
              fill={colors.mutedForeground}
              textAnchor="start"
            >
              {formatPrice(price)}
            </SvgText>
          </React.Fragment>
        ))}
        <Path d={closePath} stroke={colors.foreground} strokeWidth={1.7} fill="none" />
        <Path d={smaPath} stroke={colors.gold} strokeWidth={2} fill="none" />
        {markers.map(({ signal, index }) => (
          <React.Fragment key={`${signal.type}-${signal.confirmationSession}`}>
            <Circle
              cx={xForIndex(index)}
              cy={yForPrice(points[index]!.closePrice)}
              r={6}
              fill={signal.type === "BUY" ? colors.buyColor : colors.sellColor}
              stroke={colors.background}
              strokeWidth={1.5}
            />
            <SvgText
              x={xForIndex(index)}
              y={yForPrice(points[index]!.closePrice) + 2.5}
              fontSize={7}
              fontWeight="bold"
              fill={colors.background}
              textAnchor="middle"
            >
              {signal.type === "BUY" ? "B" : "S"}
            </SvgText>
          </React.Fragment>
        ))}
        <SvgText
          x={PAD.left}
          y={HEIGHT - 6}
          fontSize={9}
          fill={colors.mutedForeground}
          textAnchor="start"
        >
          {formatDate(points[0]!.sessionDate)}
        </SvgText>
        <SvgText
          x={PAD.left + chartWidth}
          y={HEIGHT - 6}
          fontSize={9}
          fill={colors.mutedForeground}
          textAnchor="end"
        >
          {formatDate(points.at(-1)!.sessionDate)}
        </SvgText>
      </Svg>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, paddingTop: 8 }}>
        <Legend color={colors.foreground} label="VOO close" />
        <Legend color={colors.gold} label="SMA100" />
        <Legend color={colors.buyColor} label="BUY" />
        <Legend color={colors.sellColor} label="SELL" />
      </View>
    </View>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      <Text style={{ fontSize: 11, color, fontFamily: "Inter_500Medium" }}>{label}</Text>
    </View>
  );
}
