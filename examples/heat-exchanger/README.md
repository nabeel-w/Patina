# Heat exchanger

A small exchanger for two streams of water, with 10 channels of 0.5 × 0.3 mm on each side of a sheet. Dang and others built one like it in 2012 and [measured it](https://cdn.intechopen.com/pdfs/30769/InTech-Single_phase_heat_transfer_and_fluid_flow_phenomena_of_microchannel_heat_exchangers.pdf). Patina uses the same channels to [compare its formulas with measurements](../../docs/verification.md#compared-with-measured-heat-exchangers).

**It needs voxels of 0.05 mm,** because the channels are so fine. Its `patina.yaml` asks for them. The rough preview while you move a slider in the desktop app uses larger ones, so it fails here: use `--param` instead, as in `--param Width=0.4`.

```sh
cp -R examples/heat-exchanger ~/heat-exchanger
patina check --project ~/heat-exchanger
```

At 60 °C against 22.5 °C, Patina finds a wall of 0.6 mm between the two waters, no leak, a pressure drop of 608 Pa on the hot side and 694 Pa on the cold side, and 20.4 W.

- The two waters stay apart, so that check and the wall pass.
- **The pressure drop and the heat stay inconclusive.** The formulas aren't trusted enough to pass a part yet. The channels are also only 6 voxels deep, too few to measure them well.
- The experiment gave 590 Pa, 570 Pa and 18 W. **It wasn't quite this part.** Plastic closed its channels, and here metal does, which carries more heat. Its manifolds were 3 mm long in the direction of the flow, and these are 2 mm. At 3 mm, Patina's leak check finds corners where nothing flows, and stays inconclusive.

Things to try:

- Make the channels 0.4 mm wide. The pressure drop goes up, and so does the speed of the water.
- Turn one stream round, by swapping `cold_in` and `cold_out`. Less heat gets across.

[The user guide](../../docs/guide.md#examples-to-look-at) says how to run it. The limits are made up for the example.
