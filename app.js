// Starter interactions only. Market values are deliberately not real-time.
const marketSelect = document.querySelector("#market-select");
const chartMarket = document.querySelector("#chart-market");

marketSelect.addEventListener("change", (event) => {
  chartMarket.textContent = event.target.value;
});

document.querySelectorAll(".time").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".time").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
  });
});
