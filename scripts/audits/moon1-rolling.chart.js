function buildOption(data) {
  function pct(value) { return Number(value).toFixed(1) + "%"; }
  var names = ["MOON 1", "SPXL buy-and-hold", "VOO buy-and-hold"];
  var colors = ["#61A9BD", "#CED14E", "#44986D"];
  var wins = data.filter(function (row) {
    return row["MOON 1"].totalReturn > row["SPXL buy-and-hold"].totalReturn;
  }).length;
  return {
    title: [
      {
        text: "MOON 1 beat SPXL in " + (100 * wins / data.length).toFixed(2) + "% of five-year windows",
        subtext: "Five-year CAGR by window start · continuous positions, not restarted in VOO"
      },
      { text: data.length + " overlapping daily-start windows · Sep 2010–Dec 2021 starts · ends through Dec 4, 2026 · price-only" }
    ],
    legend: { data: names },
    xAxis: { type: "time" },
    yAxis: { type: "value", scale: true, axisLabel: { formatter: pct } },
    tooltip: {
      trigger: "axis",
      formatter: function (params) {
        if (!params) return "";
        var items = Array.isArray(params) ? params : [params];
        if (!items.length) return "";
        var row = data[items[0].dataIndex];
        if (!row) return "";
        return row.start + " to " + row.end + "<br/>" + names.map(function (name) {
          return name + ": " + row[name].cagr.toFixed(2) + "% CAGR; "
            + row[name].totalReturn.toFixed(2) + "% total return";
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
          formatter: function (params) { return name + " " + pct(params.value[1]); }
        },
        data: data.map(function (row) { return [row.start, row[name].cagr]; })
      };
    })
  };
}
