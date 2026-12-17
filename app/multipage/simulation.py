"""Simple single-page app."""

import plotly.express as px
import streamlit as st
from model import Param, Trial

DEFAULTS = {
    "mean_patient_inter": 5.0,
    "mean_nurse_consult_time": 6.0,
    "sd_nurse_consult_time": 1.0,
    "num_nurses": 1,
    "nurse_cost_per_hour": 30.0,
    "sim_duration": 120,
    "num_replications": 30,
}


def reset_widgets():
    for key, value in DEFAULTS.items():
        st.session_state[key] = value


with st.container(border=True):
    st.subheader("Patients")

    st.slider(
        label="Mean patient inter-arrival time (minutes)",
        min_value=3.0,
        max_value=7.0,
        value=DEFAULTS["mean_patient_inter"],
        step=0.25,
        key="mean_patient_inter",
    )

    st.subheader("Nurses")

    mean_col, sd_col = st.columns(2)

    with mean_col:
        st.number_input(
            label="Mean consultation length (minutes)",
            min_value=3.0,
            max_value=9.0,
            value=DEFAULTS["mean_nurse_consult_time"],
            key="mean_nurse_consult_time",
        )

    with sd_col:
        st.number_input(
            label="Standard deviation of consultation length (minutes)",
            min_value=0.0,
            value=DEFAULTS["sd_nurse_consult_time"],
            key="sd_nurse_consult_time",
        )

    st.pills(
        label="Number of nurses",
        options=range(1, 5),
        default=DEFAULTS["num_nurses"],
        key="num_nurses",
    )

    st.number_input(
        label="Cost per nurse per hour (£)",
        min_value=0.0,
        value=DEFAULTS["nurse_cost_per_hour"],
        step=1.0,
        key="nurse_cost_per_hour",
        help="Nurses are costed for the full simulation duration, including time when they are not seeing patients",
    )

    st.space(size="xxsmall")
    st.subheader("Simulation")

    st.slider(
        label="Simulation duration (minutes)",
        min_value=50,
        max_value=200,
        value=DEFAULTS["sim_duration"],
        key="sim_duration",
    )

    st.slider(
        label="Number of replications",
        min_value=10,
        max_value=50,
        value=DEFAULTS["num_replications"],
        key="num_replications",
    )

with st.container(horizontal=True):
    run = st.button("Run simulation", type="primary")
    st.button("Reset to defaults", on_click=reset_widgets)

if run:
    params = Param(
        mean_patient_inter=st.session_state.mean_patient_inter,
        mean_nurse_consult_time=st.session_state.mean_nurse_consult_time,
        sd_nurse_consult_time=st.session_state.sd_nurse_consult_time,
        num_nurses=st.session_state.num_nurses,
        sim_duration=st.session_state.sim_duration,
        num_replications=st.session_state.num_replications,
        nurse_cost_per_hour=st.session_state.nurse_cost_per_hour,
    )
    trial = Trial(param=params)
    trial.run_trial()
    trial.calculate_trial_results()

    st.space()

    st.subheader("Scenario summary")

    st.write("**Nurse queue times (minutes)**")

    grid = st.grid(border=True)
    grid.metric(label="Mean", value=round(trial.trial_mean_q_time_nurse, 2))
    grid.metric(label="Standard deviation", value=round(trial.trial_sd_q_time_nurse, 2))
    grid.metric(
        label="90th percentile", value=round(trial.trial_perc_90_q_time_nurse, 2)
    )
    grid.metric(label="Standard error", value=round(trial.se_q_time_nurse, 2))
    grid.metric(
        label="95% confidence interval (lower)",
        value=round(trial.ci_lower_q_time_nurse, 2),
    )
    grid.metric(
        label="95% confidence interval (upper)",
        value=round(trial.ci_upper_q_time_nurse, 2),
    )

    st.write("**Costs**")
    grid = st.grid(border=True)
    grid.metric(
        label="Total nurse staffing cost", value=f"£{trial.total_nurse_cost:,.2f}"
    )

    st.space()
    st.subheader("Results from individual replications")
    st.write(
        "The chart shows how the mean nurse queue time varies between **individual** replications."
    )

    fig = px.histogram(
        data_frame=trial.replication_df,
        x="mean_q_time_nurse",
    )
    fig.update_layout(
        xaxis_title="Mean nurse queue time", yaxis_title="Number of replications"
    )
    st.plotly_chart(fig)

    with st.expander("View underlying data from each replication"):
        underlying = trial.replication_df[
            [
                "replication_id",
                "patient_counter",
                "mean_q_time_nurse",
                "sd_q_time_nurse",
                "perc_90_q_time_nurse",
            ]
        ]

        st.dataframe(underlying)

        st.download_button(
            label="Download table as CSV",
            data=underlying.to_csv().encode("utf-8"),
        )
