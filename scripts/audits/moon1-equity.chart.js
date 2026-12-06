function buildOption(data) {
  function usd(value) {
    return "$" + Number(value).toLocaleString("en-US", { maximumFractionDigits: 0 });
  }
  var names = ["MOON 1", "SPXL buy-and-hold", "VOO buy-and-hold", "AFTERBURNER 1"];
  var colors = ["#61A9BD", "#CED14E", "#44986D", "#DD83C9"];
  return {
    title: [
      { text: "MOON 1 trailed SPXL and AFTERBURNER over the matched period", subtext: "Growth of $100 · identical fund OHLC valuation and next-open switches" },
      { text: "Apr 18, 2013–Dec 4, 2026 · daily closes · price-only, no dividends or trading costs" }
    ],
    legend: { data: names },
    xAxis: { type: "time" },
    yAxis: { type: "value", scale: true, axisLabel: { formatter: usd } },
    tooltip: {
      trigger: "axis",
      formatter: function (params) {
        if (!params) return "";
        var items = Array.isArray(params) ? params : [params];
        if (!items.length || !items[0].value) return "";
        var date = new Date(items[0].value[0]).toISOString().slice(0, 10);
        return date + "<br/>" + items.map(function (item) {
          return item.seriesName + ": $" + Number(item.value[1]).toLocaleString("en-US", {
            minimumFractionDigits: 2, maximumFractionDigits: 2
          }) + " per $100 invested";
        }).join("<br/>");
      }
    },
    series: names.map(function (name, i) {
      return {
        name: name, type: "line", showSymbol: false,
        lineStyle: { color: colors[i], width: name === "MOON 1" ? 3 : 2 },
        itemStyle: { color: colors[i] },
        endLabel: {
          show: true,
          formatter: function (params) {
            return name + " " + usd(params.value[1]);
          }
        },
        data: data.map(function (row) { return [row.date, row[name]]; })
      };
    })
  };
}
