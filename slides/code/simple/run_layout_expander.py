if st.button("Run simulation", type="primary"):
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

    st.subheader("Results from individual replications")
    st.write(
        "The chart shows how the mean nurse queue time varies between **individual** replications."
    )

    fig = px.histogram(
        data_frame=trial.replication_df,
        x="mean_q_time_nurse",
    )
    fig.update_layout(
        xaxis_title="Mean nurse queue time",
        yaxis_title="Number of replications"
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
